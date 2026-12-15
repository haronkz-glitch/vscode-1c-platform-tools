import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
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
import { queryModule, rangeText } from './queryNameFixture';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

const files = [fixturePath('codeStyle', 'issue52-composition.cjs'),
	fixturePath('..', '..', '..', 'user-rules', 'query-ambiguous-field.js')];
const scripts = files.map(file => createRequire(__filename)(file) as RuleDefinition);
const bindings = new Map(scripts.map(({ id }, index) => [id, {
	id, kind: 'module' as const, definitionRevision: 1, path: files[index], fingerprint: fingerprint(files[index]),
}]));

suite('Code Style #52: состав исходников', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(`${format}: #35 и публичный API в Host и Worker при изменении только CFE`, async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); }
			this.timeout(120_000);
			const e = await environment();
			const runtime = metadataRuntime(e.root, jar);
			const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
			try {
				const edt = format === 'edt';
				if (edt) { await fs.unlink(path.join(e.dir, 'Configuration.xml')); }
				let { project } = e;
				project.layout.configuration = { dir: e.dir, name: 'Test', format, isExtension: false };
				const entry = edt ? '<catalogs>Catalog.Контрагенты</catalogs>' : '<Catalog>Контрагенты</Catalog>';
				const adopted = edt ? '<objectBelonging>Adopted</objectBelonging>' : '<ObjectBelonging>Adopted</ObjectBelonging>';
				const layer = async (index: number, name: string) => {
					const dir = index ? e.dir + '.Ext' + index : e.dir;
					const write = metadataWriter((file, text) => e.write(path.relative(e.dir, path.join(dir, file)), text), format);
					if (!index || !project.layout.extensions.some(root => root.dir === dir)) {
						if (index) { project.layout.extensions.push({ dir, name: 'Ext' + index, format, isExtension: true }); }
						await write('Configuration', 'Configuration', index + 1, entry, index ? adopted : '');
					}
					const uuid = '00000000-0000-4000-8000-00000000003' + index;
					const field = edt
						? `<attributes uuid="${uuid}"><name>${name}</name><objectBelonging>Own</objectBelonging><type><types>String</types></type></attributes>`
						: `<Attribute uuid="${uuid}"><Properties><Name>${name}</Name><ObjectBelonging>Own</ObjectBelonging>` +
							'<Type><v8:Type>xs:string</v8:Type></Type></Properties></Attribute>';
					return write('Catalog', 'Контрагенты', index + 10, field, index ? adopted : '');
				};
				await layer(0, 'Комментарий');
				const text = queryModule('ВЫБРАТЬ Комментарий, Добавлено ИЗ Справочник.Контрагенты КАК А ' +
					'ВНУТРЕННЕЕ СОЕДИНЕНИЕ Справочник.Контрагенты КАК Б ПО А.Ссылка = Б.Ссылка');
				const file = await e.write(edt ? 'src/Catalogs/Контрагенты/ObjectModule.bsl' : 'Catalogs/Контрагенты/Ext/ObjectModule.bsl', text);
				const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
				const bsl = new BslSourceProvider(provider, provider.queryMetadata);
				const { targets: [target] } = await bsl.enumerate(project, { files: [fileUri(file)] }, token);
				const engine = new CodeStyleEngine();
				await pool.start();
				let sequence = 0;
				const check = async (fields: string[], conflict = false) => {
					project = { ...project };
					const count = 1 + project.layout.extensions.length;
					const settings = { [scripts[0].id]: { ...effective, options: { count, fields: fields.join(','), conflict } }, [scripts[1].id]: effective };
					const run = (worker: boolean) => engine.checkTarget(project, target, bsl, scripts, settings, token, () => 0,
						undefined, undefined, worker ? { runId: 'issue52-' + ++sequence, bindings, pool, dispatch: (_token, start) => start() } : undefined);
					const host = await run(false);
					assert.equal(host.pairs.length, 2);
					for (const pair of host.pairs) {
						assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
						const descriptions = pair.dependencies.filter(dep => /\/контрагенты\.(xml|mdo)$/iu.test(decodeURI(dep.uri)));
						assert.equal(descriptions.length, count, pair.ruleId);
					}
					const query = host.pairs.find(pair => pair.ruleId === scripts[1].id)!;
					const roots = query.dependencies.filter(dep => dep.inventory);
					assert.equal(roots.length, count);
					for (const root of roots) {
						assert.ok(root.usages?.some(u => u.reason === 'lookup' && u.name === 'catalog.контрагенты'));
						assert.ok(root.usages?.some(u => u.reason === 'content' && u.kind === 'CommonAttribute'));
					}
					assert.deepEqual(query.issues.map(issue => rangeText(text, issue.location.range)),
						fields.filter(field => field === 'Комментарий' || field === 'Добавлено'));
					assert.deepEqual((await run(true)).pairs, host.pairs);
				};
				await check(['Комментарий']);
				await layer(1, 'Добавлено');
				await check(['Комментарий', 'Добавлено']);
				await layer(2, 'Второй');
				await layer(3, 'Третий');
				const fields = ['Комментарий', 'Добавлено', 'Второй', 'Третий'];
				await check(fields);
				project.layout.extensions.reverse();
				await check(fields);
				await layer(1, 'Изменено');
				await check(['Комментарий', 'Изменено', 'Второй', 'Третий']);
				await layer(1, 'Третий');
				await check(['Комментарий', 'Второй'], true);
				const [extension] = project.layout.extensions;
				const module = await e.write(path.relative(e.dir, path.join(extension.dir, path.relative(e.dir, file))), text);
				const isolated = { ...project, layout: { ...project.layout, configuration: undefined, extensions: [extension] } };
				const { targets: [local] } = await bsl.enumerate(isolated, { files: [fileUri(module)] }, token);
				const owner = await provider.readMetadataOwner(isolated, local, persistedVersion, token);
				assert.ok(owner.status === 'ready' && !owner.complete);
				assert.ok(owner.object.provenance?.issues.includes('missing-original'));
				const own = await provider.readMetadataMembers(isolated, local, { ...owner.object, view: 'local' }, undefined,
					persistedVersion, token, undefined, { select: 'names' });
				assert.ok(own.status === 'ready' && 'names' in own);
				assert.ok(own.names.includes('Третий') && !own.names.includes('Комментарий'));
				const conflicting = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
				const read = conflicting.read.bind(conflicting);
				conflicting.read = async (...args) => {
					const snapshot = await read(...args);
					const index = project.layout.extensions.findIndex(root => args[1].sourceRoot.startsWith(root.dir));
					if (index < 0 || !snapshot.dto) { return snapshot; }
					return { ...snapshot, dto: { ...snapshot.dto, extendedConfigurationObject: '00000000-0000-4000-8000-00000000004' + index } };
				};
				const split = await conflicting.listMetadata(project, target, 'Catalog', persistedVersion, token, 'composed');
				assert.ok(split.status === 'ready' && !split.complete);
				assert.equal(new Set(split.objects.map(object => object.sourceKey)).size, 4);
				assert.ok(split.objects.every(object => object.provenance?.issues.some(issue => issue.startsWith('conflicting-uuid:'))));
				project.layout.extensions.length = 0;
				await check(['Комментарий']);
			} finally {
				runtime.mock.restore();
				await pool.dispose();
				await stopMdSparrowResidents();
				await e.cleanup();
			}
		});
	}
});
