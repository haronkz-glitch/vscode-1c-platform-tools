import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
import { queryModule } from './queryNameFixture';
import { metadataRuntime, roleFixture } from './roleRightsFormats';

suite('Code Style #53: выборочные свойства и номер документа', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': скаляры, типы и изменение только нумератора в Host и Worker', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(90_000);
			const e = await environment();
			const runtime = metadataRuntime(e.root, jar);
			const pool = new WorkerPool(fixturePath('../../..', 'out/codeStyle/worker.js'), 1);
			try {
				const edt = format === 'edt';
				const { object } = await roleFixture(e, format, [['Document', 'Sale'], ['DocumentNumerator', 'Series'], ['Subsystem', 'Demo']]);
				await object('Catalog', 'Goods', 2, '', edt ? '<codeLength>9</codeLength><codeType>String</codeType>' :
					'<CodeLength>9</CodeLength><CodeType>String</CodeType>');
				await object('Subsystem', 'Demo', 5, '', edt ?
					'<includeHelpInContents>true</includeHelpInContents><useOneCommand>false</useOneCommand>' :
					'<IncludeHelpInContents>true</IncludeHelpInContents><UseOneCommand>false</UseOneCommand>');
				await object('Document', 'Sale', 6, '', edt ?
					'<numberType>String</numberType><numberLength>11</numberLength><numerator>DocumentNumerator.Series</numerator>' :
					'<NumberType>String</NumberType><NumberLength>11</NumberLength><Numerator>DocumentNumerator.Series</Numerator>');
				const series = (type: string) => object('DocumentNumerator', 'Series', 7, '', edt ?
					`<numberLength>7</numberLength><numberType>${type}</numberType>` :
					`<NumberLength>7</NumberLength><NumberType>${type}</NumberType>`);
				const numerator = canonicalFileUri(fileUri(await series('Number')));
				const file = await e.write(edt ? 'src/Documents/Sale/ObjectModule.bsl' : 'Documents/Sale/Ext/ObjectModule.bsl',
					queryModule('ВЫБРАТЬ Д.Номер ИЗ Документ.Sale КАК Д'));
				const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
				const bsl = new BslSourceProvider(provider, provider.queryMetadata);
				const { targets: [target] } = await bsl.enumerate(e.project, { files: [fileUri(file)] }, token);
				const path = fixturePath('codeStyle', 'issue53-contract.cjs');
				const rule = createRequire(__filename)(path) as RuleDefinition;
				const bindings = new Map([[rule.id, { id: rule.id, kind: 'module' as const, definitionRevision: 1, path, fingerprint: fingerprint(path) }]]);
				const engine = new CodeStyleEngine();
				await pool.start();
				for (const mode of ['namesOnly', 'numeric', 'string']) {
					if (mode === 'string') {
						await series('String');
						await provider.enumerate(e.project, {}, token);
					}
					const run = (worker: boolean) => engine.checkTarget(e.project, target, bsl, [rule],
						{ [rule.id]: { ...effective, options: { [mode]: true } } }, token, () => 0, undefined, undefined,
						worker ? { runId: mode, bindings, pool, dispatch: (_token, start) => start() } : undefined);
					const host = await run(false);
					const [pair] = host.pairs;
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					assert.equal(pair.dependencies.some(dep => dep.uri === numerator), mode !== 'namesOnly');
					assert.deepEqual(await run(true), host);
				}
			} finally {
				runtime.mock.restore();
				await pool.dispose();
				await stopMdSparrowResidents();
				await e.cleanup();
			}
		});
	}
});
