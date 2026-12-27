import { callbackEngine } from './callbackEngine';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { QueryMetadataSource } from '../../features/codeStyle/sources/metadata/queries/queryMetadataSource';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, rule, token } from './helpers';
import { metadataRuntime } from './roleRightsFormats';

interface Sample {
	readonly label: string;
	readonly root: string;
	readonly configuration: string;
	readonly modules: readonly string[];
}

suite('Code Style #50: чтение реальных выгрузок', () => {
	test('BSL и метаданные выгрузки без изменения mtimeMs модулей и Configuration.xml', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		const samples = process.env.CODE_STYLE_ISSUE50_READ_ONLY_PROJECTS;
		if (!jar || !samples) { this.skip(); }
		const parsed: unknown = JSON.parse(samples);
		assert.ok(Array.isArray(parsed) && parsed.length > 0, 'Ожидается непустой массив проектов');
		const projects = parsed as readonly Sample[];
		this.timeout(360_000);
		const e = await environment();
		// Глобальные данные расширения и производные файлы идут в каталог тестовой среды.
		const context = createMockExtensionContext(e.root, e.root);
		const definition = createRequire(__filename)(fixturePath('..', '..', '..', 'user-rules',
			'query-composite-reference-field-coverage.js')) as RuleDefinition;
		try {
			for (const sample of projects) {
				const root = path.resolve(sample.root);
				const dir = path.resolve(root, sample.configuration);
				const commands = metadataRuntime(root, jar);
				try {
					const project: ProjectRef = { root, key: projectKeyOf(root), candidate: true, excludedRoots: [], layout: {
						...e.project.layout, configuration: { dir, format: 'designer', name: sample.label, isExtension: false },
					} };
					const meta = new MetadataSourceProvider(context);
					const bsl = new BslSourceProvider(meta, new QueryMetadataSource(meta.reads, meta));
					const totals = { targets: 0, packages: 0, skippedPackages: 0, accesses: 0, knownAccesses: 0, compositeAccesses: 0, findings: 0 };
					const consumer = rule('read-only-issue50', { requires: ['sdbl.packages'],
						async check({ sdbl }) {
							const result = await sdbl.packages({ include: { semantics: { metadata: true } } });
							if (result.status === 'skipped') { return { status: 'skipped' }; }
							totals.packages += result.packages.length;
							totals.skippedPackages += result.skippedPackages.length;
							for (const pkg of result.packages) {
								totals.accesses += pkg.semantics.memberAccesses.length;
								totals.knownAccesses += pkg.semantics.memberAccesses.filter(access => access.coverage.presenceComplete).length;
								totals.compositeAccesses += pkg.semantics.memberAccesses.filter(access => access.potentialType.composite).length;
							}
							return [];
						},
					});
					const engine = callbackEngine();
					const input = sample.modules.map(module => path.resolve(root, module));
					const manifest = path.join(dir, 'Configuration.xml');
					const tracked = [...input, manifest];
					const mtimes = () => Promise.all(tracked.map(async file => (await fs.stat(file)).mtimeMs));
					const versions = await mtimes();
					const selection = { files: input.map(fileUri) };
					const inventory = await bsl.enumerate(project, selection, token);
					assert.equal(inventory.complete, true, sample.label);
					assert.equal(inventory.targets.length, input.length, sample.label);
					for (const target of inventory.targets) {
						const settings = { [consumer.id]: effective,
							[definition.id]: { ...effective, area: definition.area, category: definition.category } };
						const result = await engine.checkTarget(project, target, bsl, [consumer, definition], settings, token, () => 0);
						assert.deepEqual(result.pairs.map(pair => pair.ruleId).sort(), [consumer.id, definition.id].sort(), sample.label);
						for (const pair of result.pairs) {
							assert.ok(['completed', 'skipped'].includes(pair.status), `${sample.label}: ${pair.error?.code} ${pair.error?.message}`);
							if (pair.ruleId === definition.id) { totals.findings += pair.issues.length; }
						}
						totals.targets++;
					}
					assert.deepEqual(await mtimes(), versions, sample.label);
					assert.ok(totals.packages > 0, sample.label);
					console.log('Issue50 read-only ' + JSON.stringify({ sample: sample.label, ...totals }));
				} finally { commands.mock.restore(); }
			}
		} finally {
			await stopMdSparrowResidents();
			await e.cleanup();
		}
	});
});
