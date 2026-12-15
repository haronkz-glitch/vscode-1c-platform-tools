import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, token } from './helpers';
import { metadataFixture } from './metadataObjectsFormats';
import { queryModule, rangeText } from './queryNameFixture';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

suite('Code Style #53: регистратор в составе исходников', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': изменение только движений заимствованного документа', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(90_000);
			const e = await environment();
			const runtime = metadataRuntime(e.root, jar);
			const pool = new WorkerPool(fixturePath('../../..', 'out/codeStyle/worker.js'), 1);
			try {
				const { project } = e;
				const edt = format === 'edt';
				await metadataFixture(e, format);
				const dir = e.dir + '.Ext';
				project.layout.extensions.push({ dir, name: 'Ext', format, isExtension: true });
				const write = (file: string, text?: string) => e.write(path.relative(e.dir, path.join(dir, file)), text);
				const extension = metadataWriter(write, format);
				const manifest = 'DT-INF/PROJECT.PMF';
				if (edt) {
					const other = path.join(e.root, 'Second');
					project.layout.others.push({ dir: other, name: 'Second', format, isExtension: false });
					const second = metadataWriter((file, text) => e.write(path.relative(e.dir, path.join(other, file)), text), format);
					await second('Configuration', 'Configuration', 14);
					await write(manifest, 'Base-Project: configuration');
				}
				const adopted = edt ? '<objectBelonging>Adopted</objectBelonging>' : '<ObjectBelonging>Adopted</ObjectBelonging>';
				await extension('Configuration', 'Configuration', 11,
					edt ? '<documents>Document.Other</documents>' : '<Document>Other</Document>', adopted);
				const attribute = edt
					? '<attributes uuid="00000000-0000-4000-8000-000000000013"><name>OnlyOther</name><objectBelonging>Own</objectBelonging><type><types>String</types></type></attributes>'
					: '<Attribute uuid="00000000-0000-4000-8000-000000000013"><Properties><Name>OnlyOther</Name><ObjectBelonging>Own</ObjectBelonging>' +
						'<Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>';
				const movement = edt ? '<registerRecords>AccumulationRegister.Stock</registerRecords>'
					: '<RegisterRecords><xr:Item xsi:type="xr:MDObjectRef">AccumulationRegister.Stock</xr:Item></RegisterRecords>';
				const change = (linked: boolean) => extension('Document', 'Other', 12, attribute, adopted + (linked ? movement : ''));
				const descriptor = await change(false);
				const text = queryModule('ВЫБРАТЬ Р.Регистратор.OnlyOther ИЗ РегистрНакопления.Stock КАК Р');
				const module = await e.write(edt ? 'src/Documents/Sale/ObjectModule.bsl' : 'Documents/Sale/Ext/ObjectModule.bsl', text);
				const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
				const bsl = new BslSourceProvider(provider, provider.queryMetadata);
				const { targets: [target] } = await bsl.enumerate(project, { files: [fileUri(module)] }, token);
				const engine = new CodeStyleEngine();
				const role = (await provider.enumerate(project, {}, token)).targets.find(item => item.objectType === 'Role' && item.name === 'Test');
				assert.ok(role);
				const files = [fixturePath('codeStyle', 'issue53-recorder.cjs'),
					fixturePath('../../../user-rules/query-composite-reference-field-coverage.js'),
					fixturePath('../../../user-rules/right-subordinate-register-update.js')];
				const rules = files.map(file => createRequire(__filename)(file) as RuleDefinition);
				const [probe, query, rights] = rules;
				const bindings = new Map(rules.map(({ id }, i) => [id, { id, kind: 'module' as const,
					definitionRevision: 1, path: files[i], fingerprint: fingerprint(files[i]) }]));
				const options = Object.fromEntries(Object.entries(rights.options!).map(([key, option]) => [key, option.default]));
				await pool.start();
				let sequence = 0;
				const check = async (linked: boolean, attached = true) => {
					const pass = { ...project };
					const settings = { [probe.id]: { ...effective, options: { linked } }, [query.id]: effective,
						[rights.id]: { ...effective, options } };
					const run = async (selected: RuleDefinition[]) => {
						const metadata = selected[0] === rights;
						const execute = (worker: boolean) => engine.checkTarget(pass, metadata ? role : target, metadata ? provider : bsl,
							selected, settings, token, () => 0, undefined, undefined,
							worker ? { runId: 'issue53-' + ++sequence, bindings, pool, dispatch: (_token, start) => start() } : undefined);
						const host = await execute(false);
						for (const pair of host.pairs) {
							assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
							assert.equal(pair.dependencies.some(dep => dep.uri === canonicalFileUri(fileUri(descriptor))), attached);
							assert.deepEqual(pair.unchecked ?? [], [], pair.ruleId);
						}
						assert.deepEqual(await execute(true), host);
						return host.pairs;
					};
					const [audit] = await run([rights]);
					assert.equal(audit.issues.length, linked ? 2 : 4);
					const [coverage] = await run([query]);
					assert.deepEqual(coverage.issues.map(issue => rangeText(text, issue.location.range)), linked ? ['OnlyOther'] : []);
					const combined = await run([probe, query]);
					assert.deepEqual(combined.find(pair => pair.ruleId === query.id), coverage);
				};
				await check(false);
				await change(true);
				await check(true);
				if (edt) {
					await write(manifest, 'Base-Project: Second');
					await check(false, false);
					await write(manifest, 'Base-Project: configuration');
					await check(true);
				}
				await change(false);
				await check(false);
			} finally {
				runtime.mock.restore();
				await pool.dispose();
				await stopMdSparrowResidents();
				await e.cleanup();
			}
		});
	}
});
