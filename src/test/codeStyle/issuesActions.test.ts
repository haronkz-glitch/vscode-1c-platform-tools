import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { registerActions } from '../../features/codeStyle/actions/registerActions';
import type { ActionContext, ActionResult } from '../../features/codeStyle/actions/types';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
import type { RuleDescriptor } from '../../features/codeStyle/core/types';
import type { TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { effective, rule } from './helpers';

const references = [{ title: '№ 469 — Стандарт', url: 'https://example.invalid/rule', points: ['1.2', '3.2'] }];
const shownRules: RuleDescriptor[] = [
	{ ...rule('constructor', { references }), origin: 'user' },
	{ ...rule('metadata'), origin: 'builtin' },
	{ ...rule('off'), origin: 'builtin' },
];
const classifications = {
	['constructor']: { ...effective, area: 'queries', category: 'performance', severity: 'error' },
	metadata: { ...effective, area: 'metadata', category: 'metadata', severity: 'hint' },
	off: { ...effective, enabled: false, configuredEnabled: false },
} as const;
const root = path.resolve('test-issue-project');
const projectKey = projectKeyOf(root);
const location = (relativeFile: string, line = 2, character = 3) => ({
	uri: fileUri(path.join(root, relativeFile)),
	range: { start: { line, character }, end: { line, character: character + 3 } },
});
const target: TargetDescriptor = {
	projectKey, sourceKey: 'a', targetKey: 'test-target', sourceKind: 'metadata', format: 'designer',
	uri: location('a/object.xml').uri, sourceRoot: path.join(root, 'a'),
	objectType: 'Catalog', objectBelonging: 'common', name: 'Example',
};
function issue(id: string, ruleId: 'constructor' | 'metadata', patch: Partial<Issue> = {}): Issue {
	const { area, category, severity } = classifications[ruleId];
	return {
		id, ruleId, area, category, severity, projectKey, sourceKey: 'a', targetKey: target.targetKey,
		sourceKind: 'bsl', sourceVersion: 'private-version', message: id, location: location('a/One.bsl'), ...patch,
	};
}
const detailed = issue('meta', 'metadata', {
	sourceKind: 'metadata', location: location('a/Related.xml', 5, 8), anchor: 'metadata-anchor',
	relatedLocations: [location('a/Another.xml', 0, 1)],
	profileId: 'profile', profileLabel: 'Профиль',
	propertyFindings: [{ propertyKey: 'one', message: 'Наблюдение' }],
	propertyDifferences: [{ propertyKey: 'two', message: 'Различие', actual: false, expected: true }],
	fix: { kind: 'hint', description: 'Ручное исправление' },
});
const samples = [
	issue('second-source', 'constructor', { sourceKey: 'z', location: location('z/One.bsl') }),
	issue('second-file', 'constructor', { location: location('a/Two.bsl') }),
	issue('another-rule', 'metadata'),
	issue('tie-z', 'constructor'),
	detailed,
	issue('early', 'constructor', { location: location('a/One.bsl', 0) }),
	issue('tie-a', 'constructor'),
];
const ordered = ['early', 'tie-a', 'tie-z', 'another-rule', 'meta', 'second-file', 'second-source'];
const list = 'listIssues';
const details = 'getIssueDetails';

function issueRegistry() {
	const registry = new ActionRegistry();
	registerActions(registry);
	return registry;
}

function fixture(initial = samples, projectRoot = root, registry = issueRegistry(), excludedRoots: string[] = []) {
	const key = projectKeyOf(projectRoot);
	let issues = initial;
	let revision = 'revision-1';
	let reads = 0;
	let changeDuringProjection: (() => void) | undefined;
	const forbidden = (): never => assert.fail('Операция вызвала иной метод контекста');
	const context: ActionContext = {
		projectKey: key, projectRoot,
		listRules: forbidden, getSettingsState: forbidden, getCheckModeState: forbidden, getSourceSettingsState: forbidden,
		updateCheckMode: forbidden, updateSourceSettings: forbidden, updateRuleSettings: forbidden,
		readIssueSnapshot: async expected => {
			reads++;
			if (expected !== undefined && expected !== revision) {
				return { status: 'error', code: 'staleCursor', message: 'Начните без курсора' };
			}
			return {
				status: 'ready',
				snapshot: {
					revision, issues, rules: shownRules, sourceKeys: ['a', 'z', 'off'],
					checkMode: 'all', settings: {
						projectKey: key, enabled: true, scanOnSave: true, maxConcurrency: 2,
						categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true },
						rules: classifications,
					},
					targets: new Map([[target.targetKey, target], [IssueStore.pairId(key, detailed.ruleId, target.targetKey), target]]),
					project: { key, root: projectRoot, candidate: true, excludedRoots, layout: {
						others: [], extensions: [], testExtensions: [], processors: [], reports: [], testProcessors: [],
						externals: [], subProjects: [],
					} },
				},
				isCurrent: () => {
					if (!changeDuringProjection) { return true; }
					changeDuringProjection();
					revision = 'revision-projection';
					changeDuringProjection = undefined;
					return false;
				},
				retry: () => context.readIssueSnapshot(expected),
			};
		},
	};
	const dispatcher = new ActionDispatcher(registry, (_root, _effect, handle) => handle(context));
	return {
		send: (action: string, params: object = {}) => dispatcher.dispatch(action, { action, ...params }, projectRoot),
		reads: () => reads,
		keepRevision: (next: Issue[]) => { issues = next; },
		replace: (next: Issue[]) => { issues = next; revision = 'revision-2'; },
		race: (next: Issue[], onChange?: () => void) => {
			changeDuringProjection = () => { onChange?.(); issues = next; };
		},
	};
}
type Fixture = ReturnType<typeof fixture>;
type Page = {
	status: string; projectKey: string; checkMode: string; total: number; hasMore: boolean; nextCursor?: string;
	items: { issueId: string; ruleId: string; message: string; relatedLocations?: { file: string }[] }[];
	rules: Record<string, unknown>; notFoundIds?: string[];
};
function ready(reply: ActionResult): Page {
	assert.equal(reply.success, true, JSON.stringify(reply.error));
	assert.equal(reply.incomplete, false);
	assert.ok(reply.data && typeof reply.data === 'object');
	const page = reply.data as unknown as Page;
	assert.equal(page.status, 'ready');
	return page;
}
const ids = (page: Page) => page.items.map(item => item.issueId);
const position = (file: string, line: number) => ({
	file, range: { start: { line, column: 4 }, end: { line, column: 7 } },
});

suite('Code Style MCP: операции чтения', () => {
	test('ID-042-10-0001: путь проверяется для каждой серии выбранных URI на каждой странице', async () => {
		const a = location('a/One.bsl').uri, b = location('a/Two.bsl').uri;
		const alias = a.replace('One', '%4Fne'), lower = a.replace('One', 'one');
		const located = (uri: string, index: number) => issue(String(index), 'constructor', {
			location: { ...location('a/One.bsl'), uri },
		});
		const rows = [a, a, b, b, a, alias, lower].map(located);
		rows.splice(1, 0, detailed);
		const f = fixture(rows);
		const params = { filters: { ruleIds: ['constructor'] }, limit: 1 };
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			const first = ready(await f.send(list, params));
			assert.equal(first.total, 7);
			assert.ok(first.nextCursor);
			ready(await f.send(list, { ...params, cursor: first.nextCursor }));
			const runs = [a, b, a, alias, lower];
			assert.deepEqual(parse.mock.calls.map(call => call.arguments[0]).filter(uri => runs.includes(uri)), [...runs, ...runs]);
			f.replace([...rows, { ...located(location('../outside.bsl').uri, 7), sourceKey: 'z' }]);
			assert.equal((await f.send(list, params)).error?.code, 'resultsUnavailable');
			assert.equal((await f.send(details, { issueIds: ['0', '7'], limit: 1 })).error?.code, 'resultsUnavailable');
		} finally { parse.mock.restore(); }
	});

	test('Связанные позиции сохраняют диапазоны и разделяют пути только внутри полной страницы', async () => {
		const a = 'a/A.bsl', b = 'a/B.bsl';
		const uris = [location(a).uri, location(b).uri];
		const rows = [3, 0].map(line => issue(String(line), 'constructor', {
			location: location(a, line), relatedLocations: [location(a, line + 1), location(b, line + 2)],
		}));
		const expected = [0, 3].map(line => ({
			issueId: String(line), message: String(line), ruleId: 'constructor', sourceKey: 'a',
			targetKey: target.targetKey, sourceKind: 'bsl', ...position(a, line + 1),
			relatedLocations: [position(a, line + 2), position(b, line + 3)],
		}));
		const f = fixture(rows);
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			for (const [action, params] of [[list, { detail: 'full' }], [details, { issueIds: ['3', '0'] }]] as const) {
				const page = async (options: object = {}) => {
					parse.mock.resetCalls();
					const result = ready(await f.send(action, { ...params, ...options }));
					assert.deepEqual(parse.mock.calls.map(call => call.arguments[0]).filter(uri => uris.includes(uri)), uris);
					return result;
				};
				assert.deepEqual((await page()).items, expected);
				const first = await page({ limit: 1 });
				assert.deepEqual(first.items, [expected[0]]);
				assert.ok(first.nextCursor);
				const last = await page({ limit: 1, cursor: first.nextCursor });
				assert.deepEqual(last.items, [expected[1]]);
				assert.equal(last.hasMore, false);
			}
		} finally { parse.mock.restore(); }
	});

	test('Полная выдача проверяет точные URI связанных позиций, краткая их пропускает', async () => {
		const a = location('a/A.bsl'), b = location('a/B.bsl');
		const uris = [b.uri, b.uri.replace('B.bsl', '%42.bsl'), b.uri.replace('B.bsl', 'b.bsl')];
		const row = issue('one', 'constructor', { location: a, relatedLocations: uris.map(uri => ({ ...b, uri })) });
		const f = fixture([row]);
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			const full = ready(await f.send(list, { detail: 'full' }));
			assert.deepEqual(full.items[0].relatedLocations, ['a/B.bsl', 'a/B.bsl', 'a/b.bsl'].map(file => position(file, 3)));
			assert.deepEqual(parse.mock.calls.map(call => call.arguments[0]).filter(uri => uris.includes(uri)), uris);
			for (const uri of [location('../outside.bsl').uri, 'https://example.invalid/file.bsl']) {
				f.replace([{ ...row, relatedLocations: [b, { ...b, uri }] }]);
				parse.mock.resetCalls();
				const brief = ready(await f.send(list, { detail: 'brief' }));
				assert.deepEqual(ids(brief), ['one']);
				assert.equal(Object.hasOwn(brief.items[0], 'relatedLocations'), false);
				assert.deepEqual(parse.mock.calls.map(call => call.arguments[0]).filter(value => [a.uri, b.uri, uri].includes(value)), [a.uri]);
				assert.equal((await f.send(list, { detail: 'full' })).error?.code, 'resultsUnavailable');
				assert.equal((await f.send(details, { issueIds: ['one'] })).error?.code, 'resultsUnavailable');
			}
		} finally { parse.mock.restore(); }
	});

	test('Общий обработчик заново проверяет связанный путь в исключённом каталоге другого проекта', async () => {
		const registry = issueRegistry();
		const sub = path.join(root, 'sub');
		const relatedLocations = [location('sub/B.bsl')];
		const primary = issue('one', 'constructor', { location: location('A.bsl') });
		const parent = fixture([primary], root, registry, [sub]);
		const child = fixture([{ ...primary, projectKey: projectKeyOf(sub), location: location('sub/A.bsl'), relatedLocations }], sub, registry);
		const params = { detail: 'full' };
		assert.deepEqual(ids(ready(await parent.send(list, params))), ['one']);
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			const page = ready(await child.send(list, params));
			assert.deepEqual(page.items[0].relatedLocations, [position('B.bsl', 3)]);
			parent.keepRevision([{ ...primary, relatedLocations }]);
			assert.equal((await parent.send(list, params)).error?.code, 'resultsUnavailable');
			assert.equal(parse.mock.calls.filter(call => call.arguments[0] === relatedLocations[0].uri).length, 2);
		} finally { parse.mock.restore(); }
	});

	test('ID-023-04-0001: строгая валидация, ИЛИ внутри фильтра и И между фильтрами', async () => {
		const f = fixture();
		assert.deepEqual(ready(await f.send(list, { filters: {} })), ready(await f.send(list)));
		const query = ordered.filter(id => id !== 'meta' && id !== 'another-rule');
		for (const [filters, expected] of [
			[{ area: ['queries', 'forms'] }, query],
			[{ area: ['queries', 'metadata'] }, ordered],
			[{ category: ['performance'] }, query],
			[{ severity: ['hint'] }, ['another-rule', 'meta']],
			[{ ruleIds: ['constructor'] }, query],
			[{ sourceKeys: ['z'] }, ['second-source']],
			[{ area: ['queries', 'metadata'], severity: ['error'], sourceKeys: ['z', 'off'] }, ['second-source']],
			[{ ruleIds: ['off'], sourceKeys: ['off'] }, []],
			[{ area: ['rights'] }, []],
		] as const) {
			const page = ready(await f.send(list, { filters }));
			assert.deepEqual(ids(page), expected);
			assert.equal(page.total, expected.length);
		}
		const before = f.reads();
		for (const params of [{ filters: null }, { filters: { area: [] } }, { filters: { area: 'bsl' } },
			{ filters: { area: ['unknown'] } }, { filters: { wrong: ['bsl'] } }, { detail: 'normal' },
			{ limit: 0 }, { limit: 1.5 }, { limit: Number.MAX_SAFE_INTEGER + 1 }, { limit: null }, { unknown: true }]) {
			assert.equal((await f.send(list, params)).success, false, JSON.stringify(params));
		}
		for (const params of [{}, { issueIds: [] }, { issueIds: null }, { issueIds: [''] },
			{ issueIds: ['ok', 1] }, { issueIds: ['ok'], detail: 'brief' }]) {
			assert.equal((await f.send(details, params)).success, false, JSON.stringify(params));
		}
		assert.equal(f.reads(), before);
		for (const filters of [{ ruleIds: ['Constructor'] }, { sourceKeys: ['unknown'] }]) {
			const rejected = await f.send(list, { filters });
			assert.equal(rejected.success, false);
			assert.match(rejected.error!.message, /Constructor|unknown/);
		}
	});

	test('ID-023-04-0002/0003: DTO, стабильный порядок и выборочная текущая детализация', async () => {
		const f = fixture();
		const brief = ready(await f.send(list));
		assert.deepEqual(ids(brief), ordered);
		const briefMeta = {
			issueId: 'meta', ruleId: 'metadata', sourceKey: 'a', message: 'meta', file: 'a/Related.xml',
			range: { start: { line: 6, column: 9 }, end: { line: 6, column: 12 } },
		};
		assert.deepEqual(brief.items.find(item => item.issueId === 'meta'), briefMeta);
		const queryRule = { title: shownRules[0].title, area: 'queries', category: 'performance', severity: 'error' };
		assert.ok(Object.hasOwn(brief.rules, 'constructor'));
		assert.deepEqual(brief.rules.constructor, queryRule);
		assert.equal(Object.hasOwn(brief, 'notFoundIds'), false);
		const first = ready(await f.send(list, { limit: 1 }));
		assert.deepEqual(Object.keys(first.rules), ['constructor']);

		const full = ready(await f.send(list, { detail: 'full' }));
		assert.deepEqual(ids(full), ordered);
		const { anchor, fix, profileId, profileLabel, propertyDifferences, propertyFindings } = detailed;
		const fullMeta = {
			...briefMeta, targetKey: detailed.targetKey, sourceKind: 'metadata', anchor, fix, profileId, profileLabel,
			propertyDifferences, propertyFindings, metadata: { objectType: 'Catalog', objectBelonging: 'common', name: 'Example' },
			relatedLocations: [{ file: 'a/Another.xml', range: { start: { line: 1, column: 2 }, end: { line: 1, column: 5 } } }],
		};
		assert.deepEqual(full.items.find(item => item.issueId === 'meta'), fullMeta);
		assert.equal(Object.hasOwn(full.items[0], 'anchor'), false);
		assert.equal(Object.hasOwn(full.items[0], 'sourceVersion'), false);
		assert.deepEqual(full.rules.constructor, { ...queryRule, description: shownRules[0].description, references });
		assert.deepEqual(JSON.parse(JSON.stringify(full)), full);
		const params = { issueIds: ['meta', 'tie-a', 'meta', 'other-project', 'erased'] };
		const selected = ready(await f.send(details, params));
		assert.equal(selected.total, 2);
		assert.deepEqual(selected.items, full.items.filter(item => ['meta', 'tie-a'].includes(item.issueId)));
		assert.deepEqual(selected.notFoundIds, ['erased', 'other-project']);
		assert.deepEqual(ready(await f.send(details, { issueIds: [...params.issueIds].reverse() })), selected);
		assert.deepEqual(ready(await f.send(details, { issueIds: ['other-mode', '  id'] })).notFoundIds, ['  id', 'other-mode']);

		// Equal sort keys retain both positions, but a requested ID is consumed only once.
		const duplicate = fixture(['first', 'second'].map(message => issue('same', 'constructor', { message })));
		const one = ready(await duplicate.send(list, { limit: 1 }));
		assert.deepEqual(one.items.map(row => row.message), ['first']);
		assert.ok(one.nextCursor);
		const two = ready(await duplicate.send(list, { limit: 1, cursor: one.nextCursor }));
		assert.deepEqual(two.items.map(row => row.message), ['second']);
		assert.equal(two.hasMore, false);
		assert.deepEqual(ready(await duplicate.send(details, { issueIds: ['same'] })).items.map(row => row.message), ['first']);

		f.replace([{ ...detailed, message: 'Перепроверено' }]);
		assert.deepEqual(ready(await f.send(details, params)).items, [{ ...fullMeta, message: 'Перепроверено' }]);
		f.replace([{ ...detailed, severity: 'information' }]);
		assert.equal((await f.send(list)).error?.code, 'resultsUnavailable');
		assert.equal((await f.send(list, { filters: { ruleIds: ['constructor'] } })).error?.code, 'resultsUnavailable');
		assert.equal((await f.send(details, { issueIds: ['erased'] })).error?.code, 'resultsUnavailable');
	});

	test('ID-023-04-0004: общая пагинация, уникальные отсутствующие ID и точный размер compact data', async () => {
		const records = Array.from({ length: 103 }, (_, index) => issue('id-' + String(index).padStart(3, '0'), 'constructor'));
		const keys = records.map(record => record.id);
		const absent = Array.from({ length: 110 }, (_, index) => 'missing-' + String(index).padStart(3, '0'));
		const f = fixture(records);
		for (const [action, params, missing] of [[list, {}, []], [details, { issueIds: [...keys, ...absent, ...keys] }, absent]] as const) {
			for (const limit of [undefined, 1, 20, 1000]) {
				const request = { ...params, ...(limit === undefined ? {} : { limit }) };
				const found: string[] = [], notFound: string[] = [];
				let page = ready(await f.send(action, request));
				assert.equal(page.items.length, Math.min(limit ?? 100, keys.length));
				while (true) {
					assert.equal(page.total, keys.length);
					found.push(...ids(page));
					notFound.push(...page.notFoundIds ?? []);
					if (!page.hasMore) { assert.equal(Object.hasOwn(page, 'nextCursor'), false); break; }
					assert.ok(page.nextCursor);
					page = ready(await f.send(action, { ...request, cursor: page.nextCursor }));
				}
				assert.deepEqual(found, keys);
				assert.deepEqual(notFound, missing);
			}
		}
		const zero = ready(await f.send(details, { issueIds: absent }));
		assert.equal(zero.total, 0);
		assert.equal(zero.hasMore, true);
		assert.deepEqual(zero.notFoundIds, absent.slice(0, 100));
		assert.deepEqual(ready(await f.send(details, { issueIds: absent, cursor: zero.nextCursor })).notFoundIds, absent.slice(100));

		for (const action of [list, details]) {
			const request = action === list ? {} : { issueIds: ['edge', 'next'] };
			const edge = issue('edge', 'constructor', { message: 'ё' });
			const next = issue('next', 'metadata', { message: 'я'.repeat(10_000) });
			const boundary = fixture([edge, next]);
			const first = ready(await boundary.send(action, { ...request, limit: 1 }));
			const length = (page: Page) => JSON.stringify({ action, incomplete: false, result: page }).length;
			const filler = 'ё'.repeat(95_000 - length(first));
			const full = fixture([{ ...edge, message: edge.message + filler }, next]);
			const exact = ready(await full.send(action, request));
			assert.equal(length(exact), 95_000);
			assert.deepEqual(ids(exact), ['edge']);
			assert.deepEqual(Object.keys(exact.rules), ['constructor']);
			assert.ok(exact.nextCursor);
			const tail = ready(await full.send(action, { ...request, cursor: exact.nextCursor }));
			assert.deepEqual(ids(tail), ['next']);
			assert.deepEqual(Object.keys(tail.rules), ['metadata']);
			assert.equal(Object.hasOwn(tail, 'nextCursor'), false);
			const over = fixture([{ ...edge, message: edge.message + filler + 'ф' }, next]);
			const error = await over.send(action, request);
			assert.equal(error.success, false);
			assert.equal(error.error?.code, 'issueTooLarge');
			assert.match(JSON.stringify(error.data), /"issueId":"edge"/);

			const finalRequest = action === list ? {} : { issueIds: ['edge'] };
			const short = ready(await fixture([edge]).send(action, finalRequest));
			const final = fixture([{ ...edge, message: edge.message + 'ё'.repeat(95_000 - length(short)) }]);
			const last = ready(await final.send(action, finalRequest));
			assert.equal(length(last), 95_000);
			assert.equal(last.hasMore, false);
			assert.equal(Object.hasOwn(last, 'nextCursor'), false);
		}
	});

	test('ID-023-04-0005: курсор проверяет нормализованные параметры, целостность и область', async () => {
		const registry = issueRegistry();
		const f = fixture(samples, root, registry);
		const params = { filters: { area: ['queries', 'metadata'] }, limit: 2 };
		const first = ready(await f.send(list, params));
		assert.ok(first.nextCursor);
		const cursor = first.nextCursor;
		assert.deepEqual(ids(ready(await f.send(list, {
			limit: 2, detail: 'brief', filters: { area: ['metadata', 'queries', 'metadata'] }, cursor,
		}))), ordered.slice(2, 4));
		const mismatch = async (instance: Fixture, action: string, extra: object, code: string) => {
			const answer = await instance.send(action, extra);
			assert.equal(answer.success, false);
			assert.equal(answer.error?.code, code);
		};
		for (const extra of [{ filters: { area: ['queries'] } }, { detail: 'full' }, { limit: 1 }]) {
			await mismatch(f, list, { ...params, cursor, ...extra }, 'cursorMismatch');
		}
		const tampered = cursor.slice(0, -1) + (cursor.endsWith('x') ? 'y' : 'x');
		await mismatch(f, list, { ...params, cursor: 'invalid-base64' }, 'invalidCursor');
		await mismatch(f, list, { ...params, cursor: tampered }, 'invalidCursor');
		await mismatch(f, details, { issueIds: ordered, limit: 2, cursor }, 'cursorMismatch');
		await mismatch(fixture(), list, { ...params, cursor }, 'invalidCursor');
		await mismatch(fixture(samples, root + '-other'), list, { ...params, cursor }, 'invalidCursor');
		await mismatch(fixture([], root + '-other', registry), list, { ...params, cursor }, 'cursorMismatch');
		const pick = { issueIds: [...ordered, 'unavailable'], limit: 2 };
		const selected = ready(await f.send(details, pick));
		assert.deepEqual(ids(ready(await f.send(details, {
			issueIds: [...pick.issueIds].reverse(), limit: 2, cursor: selected.nextCursor,
		}))), ordered.slice(2, 4));
		await mismatch(f, details, { ...pick, issueIds: ordered, cursor: selected.nextCursor }, 'cursorMismatch');
		f.keepRevision([samples[0]]);
		await mismatch(f, list, { ...params, cursor }, 'invalidCursor');
		f.replace(samples);
		await mismatch(f, list, { ...params, cursor }, 'staleCursor');
	});

	test('ID-023-04-0012: снимок заменён во время подготовки ответа', async () => {
		const fresh = fixture();
		fresh.race([{ ...detailed, message: 'Новая ревизия' }]);
		const page = ready(await fresh.send(list));
		assert.deepEqual(page.items.map(item => [item.issueId, item.message]), [['meta', 'Новая ревизия']]);
		assert.deepEqual(Object.keys(page.rules), ['metadata']);
		assert.equal(fresh.reads(), 2);

		const b = 'a/B.bsl';
		const snapshot = (message: string, line: number) => [issue('one', 'constructor', {
			message, location: location('a/A.bsl', line), relatedLocations: [location(b, line + 1), location(b, line + 2)],
		})];
		const f = fixture(snapshot('Старое', 0));
		const uri = location(b).uri;
		const parse = mock.method(vscode.Uri, 'parse');
		try {
			const count = () => parse.mock.calls.filter(call => call.arguments[0] === uri).length;
			let beforeRetry = 0;
			f.race(snapshot('Новое', 5), () => { beforeRetry = count(); });
			const full = ready(await f.send(list, { detail: 'full' }));
			assert.equal(f.reads(), 2);
			assert.equal(beforeRetry, 1);
			assert.equal(count(), 2);
			assert.deepEqual(full.items, [{
				issueId: 'one', message: 'Новое', ruleId: 'constructor', sourceKey: 'a',
				targetKey: target.targetKey, sourceKind: 'bsl', ...position('a/A.bsl', 6),
				relatedLocations: [position(b, 7), position(b, 8)],
			}]);
		} finally { parse.mock.restore(); }

		const existing = fixture();
		const first = ready(await existing.send(list, { limit: 1 }));
		existing.race([{ ...detailed, message: 'Новая ревизия' }]);
		const stale = await existing.send(list, { limit: 1, cursor: first.nextCursor });
		assert.equal(stale.success, false);
		assert.equal(stale.error?.code, 'staleCursor');
	});
});
