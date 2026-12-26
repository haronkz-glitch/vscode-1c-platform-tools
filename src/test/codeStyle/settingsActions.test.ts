import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { settingsActions } from '../../features/codeStyle/actions/settingsActions';
import type { ActionContext } from '../../features/codeStyle/actions/types';
import type {
	CheckMode, ProjectSettingsState, RuleDescriptor, RuleSettingsChange, SourceSettingsChange, SourceSettingsEntry,
} from '../../features/codeStyle/core/types';
import type { EffectiveRuleSettings } from '../../features/codeStyle/contracts/rule';
import { effective, rule } from './helpers';

const root = path.resolve('project');
const projectKey = 'test-project';
const categories = { style: true, metadata: true, performance: false, security: true, reliability: true, compatibility: true };
const query = { area: 'queries', category: 'performance' } as const;

function fixture() {
	const registry = new ActionRegistry();
	for (const action of settingsActions) { registry.register(action); }
	const reads: unknown[] = [];
	const sourceWrites: (readonly SourceSettingsChange[])[] = [];
	const ruleWrites: (readonly RuleSettingsChange[])[] = [];
	const modeWrites: CheckMode[] = [];
	const rules: RuleDescriptor[] = [
		{ ...rule('common-module-type'), origin: 'builtin' },
		{ ...rule('query-kept'), origin: 'user' },
		{ ...rule('query-exception'), origin: 'user' },
		{ ...rule('metadata-rule', { area: 'metadata', category: 'metadata' }), origin: 'builtin' },
	];
	let settings: Record<string, EffectiveRuleSettings> = {
		'common-module-type': { ...effective },
		'query-kept': { ...effective, ...query, enabled: false, options: { limit: 7 } },
		'query-exception': { ...effective, ...query, severity: 'error', enabled: false },
		'metadata-rule': { ...effective, area: 'metadata', category: 'metadata', severity: 'hint', configuredEnabled: false, enabled: false },
	};
	const entries: [string, string, SourceSettingsEntry['kind'], string, boolean, boolean][] = [
		['primary', 'Конфигурация', 'configuration', 'src/cf', true, true],
		['extra-a', 'БСП', 'configuration', 'vendor-a/БСП', false, true],
		['extra-b', 'БСП', 'configuration', 'vendor-b/БСП', false, false],
		['extension', 'Расширение', 'extension', 'src/cfe/Ext', false, true],
		['test-extension', 'Тесты', 'extension', 'tests/cfe/Test', false, false],
		['processor', 'Обработка', 'processor', 'tests/epf/Processor', false, false],
		['report', 'Отчёт', 'report', 'src/erf/Report', false, true],
	];
	let sources: SourceSettingsEntry[] = entries.map(([sourceKey, name, kind, relativePath, primary, enabled]) => ({
		projectKey, sourceKey, name, kind, root: path.join(root, relativePath), primary, enabled, entry: '', format: 'designer',
	}));
	let mode: CheckMode = 'all';
	let rejectModeWrite = false;
	let rejectSourceRead = false;
	let ruleErrors: ProjectSettingsState['ruleErrors'];
	let contextEntries = 0;
	const dispatcher = new ActionDispatcher(registry, (projectRoot, _effect, handle) => {
		contextEntries++;
		return handle({
			projectRoot,
			projectKey,
			readIssueSnapshot: async () => assert.fail('Неожиданное чтение нарушений'),
			listRules: () => rules,
			getCheckModeState: async () => {
				reads.push('checkMode');
				return { projectKey, mode, gitState: 'available', clean: true, repositories: [], sources: [], errors: [] };
			},
			updateCheckMode: async next => {
				if (rejectModeWrite) { throw new Error('Хранилище недоступно'); }
				modeWrites.push(next);
				mode = next;
			},
			getSourceSettingsState: async () => {
				reads.push('sources');
				if (rejectSourceRead) { throw new Error('Ошибка чтения источников'); }
				return { projectKey, sources };
			},
			updateSourceSettings: async changes => {
				sourceWrites.push(changes);
				const byKey = new Map(changes.map(change => [change.sourceKey, change.enabled]));
				sources = sources.map(source => ({ ...source, enabled: byKey.get(source.sourceKey) ?? source.enabled }));
			},
			getSettingsState: ruleIds => {
				reads.push(ruleIds ?? 'rules');
				return {
					settings: {
						projectKey, enabled: true, scanOnSave: true, maxConcurrency: 2, categories,
						rules: Object.fromEntries(Object.entries(settings).filter(([id]) => !ruleIds || ruleIds.includes(id))),
					},
					ruleErrors: ruleErrors && Object.fromEntries(Object.entries(ruleErrors).filter(([id]) => !ruleIds || ruleIds.includes(id))),
				};
			},
			updateRuleSettings: async changes => {
				ruleWrites.push(changes);
				settings = { ...settings };
				for (const { ruleId, patch } of changes) {
					const current = settings[ruleId];
					const configuredEnabled = patch.enabled ?? current.configuredEnabled;
					settings[ruleId] = { ...current, configuredEnabled, enabled: configuredEnabled && categories[current.category] };
				}
			},
		} satisfies ActionContext);
	}, effect => effect !== 'sourceWrite');
	const dispatch = (action: string, payload: object = {}) => dispatcher.dispatch(action, { action, ...payload }, root);
	const writeCount = () => sourceWrites.length + modeWrites.length + ruleWrites.length;
	return {
		registry, dispatch, reads, sourceWrites, ruleWrites, modeWrites, writeCount, contextEntries: () => contextEntries,
		failModeWrite: () => { rejectModeWrite = true; },
		failSourceRead: () => { rejectSourceRead = true; },
		addInvalidRule: () => {
			rules.push({ ...rule('broken-rule'), origin: 'user' });
			ruleErrors = { 'broken-rule': 'Некорректная опция' };
		},
	};
}

suite('Code Style MCP: операции настроек', () => {
	test('038-12-0002: схема и валидатор требуют enabled и один селектор в порядке справки', async () => {
		const f = fixture();
		for (const [action, examples] of [
			['setSources', { sourceKeys: ['primary'], group: 'extensions' }],
			['setRules', { ruleIds: ['query-kept'], area: 'bsl', category: 'style', severity: 'warning', all: true }],
		] as const) {
			const definition = f.registry.get(action)!;
			const { changes: { items } } = definition.inputSchema.properties as { changes: { items: {
				required: string[]; properties: Record<string, { type: string; const?: boolean }>; oneOf: object[];
			} } };
			const names = Object.keys(examples);
			assert.deepEqual(items.required, ['enabled']);
			assert.deepEqual(Object.keys(items.properties), ['enabled', ...names]);
			assert.equal(items.properties.enabled.type, 'boolean');
			assert.deepEqual(items.oneOf, names.map(name => ({ required: [name] })));
			if (action === 'setRules') { assert.equal(items.properties.all.const, true); }
			for (const [key, value] of Object.entries(examples)) {
				const params = { action, changes: [{ [key]: value, enabled: false }] };
				assert.deepEqual(definition.validate(params), params);
			}
			for (const selectors of [{}, examples]) {
				const answer = await f.dispatch(action, { changes: [{ ...selectors, enabled: false }] });
				assert.equal(answer.error?.message, 'changes[0]: укажите ровно один селектор из ' + names.join(', ') + '.');
			}
		}
		assert.equal(f.writeCount(), 0);
	});

	test('ID-022-03-0003: опубликованные примеры проходят валидацию и передаются обработчикам', async () => {
		for (const action of fixture().registry.list()) {
			assert.ok(action.examples.length > 0, action.id);
			for (const example of action.examples) {
				const f = fixture();
				const payload = JSON.parse(JSON.stringify(example)
					.replace(/<sourceKey[^>]*>/g, 'extension').replace(/<ruleId[^>]*>/g, 'query-exception'));
				assert.equal(payload.action, action.id);
				const result = await f.dispatch(action.id, payload);
				assert.ok(result.success, JSON.stringify({ example, error: result.error }));
				assert.ok(f.reads.length || f.modeWrites.length, action.id);
			}
		}
	});

	test('ID-022-03-0003: неверные поля, условия и значения отвергаются без записи', async () => {
		const f = fixture();
		for (const [action, payload] of [
			['getSettings', { section: 'rules', enabled: true }],
			['getSettings', { section: ['rules'] }],
			['setCheckMode', {}],
			['setCheckMode', { checkMode: ['changes'] }],
			['setCheckMode', { checkMode: 'toggle' }],
			['setSources', {}],
			['setSources', { changes: [] }],
			['setSources', { changes: [{ group: 'extensions' }] }],
			['setSources', { changes: [{ enabled: true }] }],
			['setSources', { changes: [{ group: 'primary', sourceKeys: ['primary'], enabled: true }] }],
			['setSources', { changes: [{ group: 'invalid', enabled: true }] }],
			['setSources', { changes: [{ sourceKeys: [], enabled: true }] }],
			['setSources', { changes: [{ sourceKeys: [''], enabled: true }] }],
			['setRules', { changes: [] }],
			['setRules', { changes: [{ all: false, enabled: false }] }],
			['setRules', { changes: [{ all: true, enabled: 'false' }] }],
			['setRules', { changes: [{ area: 'bsl', severity: 'warning', enabled: true }] }],
			['setRules', { changes: [{ ruleIds: ['common-module-type'], options: {}, enabled: false }] }],
			['setRules', { changes: [{ all: true, enabled: false }, { area: 'invalid', enabled: true }] }],
		] as const) {
			const result = await f.dispatch(action, payload);
			assert.equal(result.success, false, JSON.stringify({ action, payload }));
			assert.equal(result.error?.code, 'actionFailed', JSON.stringify({ action, payload }));
			assert.ok(result.error?.message);
			assert.equal(f.contextEntries(), 0, action);
			assert.equal(f.writeCount(), 0, action);
		}
	});

	test('ID-022-03-0005: читает только выбранные разделы и возвращает эффективные настройки и сводки', async () => {
		const f = fixture();
		const { data, incomplete, success } = await f.dispatch('getSettings');
		assert.equal(success, true);
		assert.equal(incomplete, false);
		assert.deepEqual(Object.keys(data!).sort(), ['checkMode', 'groups', 'projectKey', 'rules', 'sources']);
		const all = data as unknown as {
			projectKey: string; checkMode: { mode: string }; rules: { ruleId: string }[];
			sources: { sourceKey: string; name: string; enabled: boolean }[];
			groups: { rules: Record<string, Group[]>; sources: Group[] };
		};
		assert.equal(all.projectKey, projectKey);
		assert.equal(all.checkMode.mode, 'all');
		assert.equal(all.rules.length, 4);
		assert.doesNotMatch(JSON.stringify(data), /"documentation"|"changes"/);
		assert.deepEqual(all.rules.find(item => item.ruleId === 'query-kept'), {
			ruleId: 'query-kept', title: 'Тестовые данные', origin: 'user', ...query, severity: 'warning',
			configuredEnabled: true, enabled: false,
		});
		assert.deepEqual(all.rules.find(item => item.ruleId === 'common-module-type'), {
			ruleId: 'common-module-type', title: 'Тестовые данные', origin: 'builtin', area: 'bsl', category: 'style',
			severity: 'warning', configuredEnabled: true, enabled: true,
		});
		assert.deepEqual(all.sources.filter(source => source.name === 'БСП').map(source => source.sourceKey).sort(), ['extra-a', 'extra-b']);
		assert.deepEqual(all.sources.find(source => source.sourceKey === 'extra-b'), {
			sourceKey: 'extra-b', name: 'БСП', kind: 'configuration', primary: false, enabled: false, relativePath: path.join('vendor-b', 'БСП'),
		});

		interface Group { key: string; title: string; total: number; enabledCount: number; checked: boolean }
		function counts(groups: Group[]) {
			assert.ok(groups.every(group => group.title.length > 0));
			return Object.fromEntries(groups.map(({ key, total, enabledCount, checked }) => [key, [total, enabledCount, checked]]));
		}
		assert.deepEqual(Object.keys(all.groups.rules).sort(), ['area', 'category', 'severity']);
		assert.deepEqual(counts(all.groups.rules.area), {
			bsl: [1, 1, true], queries: [2, 2, true], metadata: [1, 0, false], forms: [0, 0, false], rights: [0, 0, false],
		});
		assert.deepEqual(counts(all.groups.rules.category).performance, [2, 2, true]);
		assert.deepEqual(counts(all.groups.rules.severity).warning, [2, 2, true]);
		assert.deepEqual(counts(all.groups.sources), {
			all: [7, 4, false], extensions: [2, 1, false], processors: [1, 0, false],
			reports: [1, 1, true], otherConfigurations: [2, 1, false],
		});

		for (const [section, reads] of [
			['checkMode', ['checkMode']], ['rules', ['rules']], ['sources', ['sources']], ['groups', ['rules', 'sources']],
		] as const) {
			f.reads.length = 0;
			const result = await f.dispatch('getSettings', { section });
			assert.equal(result.success, true);
			assert.deepEqual(result.data, { projectKey, [section]: all[section] });
			assert.deepEqual([...f.reads].sort(), [...reads].sort());
		}
		assert.equal(f.writeCount(), 0);
	});

	test('ID-022-03-0005: частичное чтение сохраняет доступные данные и причины', async () => {
		const f = fixture();
		f.addInvalidRule();
		f.failSourceRead();
		const result = await f.dispatch('getSettings');
		assert.equal(result.success, true);
		assert.equal(result.incomplete, true);
		const data = result.data as { checkMode: object; groups: { rules: object }; rules: object[]; warnings: object[] };
		assert.ok(data.checkMode && data.groups.rules && data.rules.length === 4);
		assert.equal(data.warnings.length, 2);
		assert.match(JSON.stringify(data.warnings), /broken-rule/);
		assert.match(JSON.stringify(data.warnings), /Некорректная опция/);
		assert.match(JSON.stringify(data.warnings), /Ошибка чтения источников/);
		assert.equal(f.writeCount(), 0);
	});

	test('ID-022-03-0006: подтверждает режим, поддерживает повтор и передаёт отказ сохранения', async () => {
		const f = fixture();
		for (const checkMode of ['changes', 'changes', 'all']) {
			const result = await f.dispatch('setCheckMode', { checkMode });
			assert.equal(result.success, true);
			const data = result.data as { projectKey: string; checkMode: { mode: string; gitState: string } };
			assert.equal(data.projectKey, projectKey);
			assert.equal(data.checkMode.mode, checkMode);
			assert.equal(data.checkMode.gitState, 'available');
		}
		assert.deepEqual(f.modeWrites, ['changes', 'changes', 'all']);
		f.failModeWrite();
		const failed = await f.dispatch('setCheckMode', { checkMode: 'changes' });
		assert.equal(failed.success, false);
		assert.match(failed.error?.message ?? '', /Хранилище недоступно/);
	});

	test('ID-022-03-0007: источники сохраняются одним набором итоговых различий', async () => {
		const f = fixture();
		const changes = [
			{ group: 'all', enabled: false },
			{ group: 'extensions', enabled: true },
			{ sourceKeys: ['extension', 'extension'], enabled: false },
		];
		const unknown = await f.dispatch('setSources', { changes: [...changes, { sourceKeys: ['unknown'], enabled: true }] });
		assert.equal(unknown.success, false);
		assert.match(unknown.error?.message ?? '', /unknown/);
		assert.equal(f.writeCount(), 0);
		assert.deepEqual((await f.dispatch('setSources', { changes })).data, { projectKey, selectedCount: 7, changedCount: 5 });
		assert.equal(f.sourceWrites.length, 1);
		assert.deepEqual(Object.fromEntries(f.sourceWrites[0].map(change => [change.sourceKey, change.enabled])), {
			primary: false, 'extra-a': false, extension: false, 'test-extension': true, report: false,
		});
		assert.equal(f.sourceWrites[0].length, 5);
		assert.deepEqual((await f.dispatch('setSources', { changes })).data, { projectKey, selectedCount: 7, changedCount: 0 });
		assert.equal(f.sourceWrites.length, 1);

		const others = fixture();
		assert.deepEqual((await others.dispatch('setSources', { changes: [{ group: 'otherConfigurations', enabled: false }] })).data,
			{ projectKey, selectedCount: 2, changedCount: 1 });
		assert.deepEqual(others.sourceWrites, [[{ sourceKey: 'extra-a', enabled: false }]]);
	});

	test('ID-022-03-0008: правила группируются по эффективным полям и меняют только итоговые галочки', async () => {
		const f = fixture();
		const changes = [
			{ all: true, enabled: false },
			{ area: 'queries', enabled: true },
			{ ruleIds: ['query-exception', 'metadata-rule'], enabled: false },
		];
		const unknown = await f.dispatch('setRules', { changes: [...changes, { ruleIds: ['unknown'], enabled: true }] });
		assert.equal(unknown.success, false);
		assert.match(unknown.error?.message ?? '', /unknown/);
		assert.equal(f.writeCount(), 0);
		assert.deepEqual((await f.dispatch('setRules', { changes })).data, { projectKey, selectedCount: 4, changedCount: 2 });
		assert.equal(f.ruleWrites.length, 1);
		assert.deepEqual([...f.ruleWrites[0]].sort((a, b) => a.ruleId.localeCompare(b.ruleId)), [
			{ ruleId: 'common-module-type', patch: { enabled: false } }, { ruleId: 'query-exception', patch: { enabled: false } },
		]);
		assert.deepEqual((await f.dispatch('setRules', { changes })).data, { projectKey, selectedCount: 4, changedCount: 0 });
		assert.equal(f.ruleWrites.length, 1);

		const overlap = [
			{ category: 'performance', enabled: false }, { severity: 'warning', enabled: true },
		];
		assert.deepEqual((await f.dispatch('setRules', { changes: overlap })).data, { projectKey, selectedCount: 3, changedCount: 1 });
		assert.deepEqual(f.ruleWrites[1], [{ ruleId: 'common-module-type', patch: { enabled: true } }]);
		assert.deepEqual((await f.dispatch('setRules', { changes: overlap.slice().reverse() })).data, { projectKey, selectedCount: 3, changedCount: 1 });
		assert.deepEqual(f.ruleWrites[2], [{ ruleId: 'query-kept', patch: { enabled: false } }]);
	});

	test('ID-022-03-0008: точечная запись не проверяет настройки посторонних правил', async () => {
		const f = fixture();
		f.addInvalidRule();
		const changes = [{ ruleIds: ['common-module-type'], enabled: false }];
		const broken = await f.dispatch('setRules', { changes: [...changes, { ruleIds: ['broken-rule'], enabled: true }] });
		assert.equal(broken.success, false);
		assert.match(broken.error?.message ?? '', /Некорректная опция/);
		assert.equal(f.writeCount(), 0);

		f.reads.length = 0;
		const valid = await f.dispatch('setRules', { changes });
		assert.deepEqual(valid.data, { projectKey, selectedCount: 1, changedCount: 1 });
		assert.deepEqual(f.reads, [['common-module-type'], ['common-module-type']]);
	});
});
