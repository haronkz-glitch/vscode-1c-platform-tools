import * as assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { ReadView } from '../../features/codeStyle/core/store/readView';
import { inspectIssueResults } from '../../features/codeStyle/core/issueReadState';
import {
	ISSUE_READ_TIMEOUT_MS, ResultsReadiness, type IssueReadSnapshot, type IssueReadState,
} from '../../features/codeStyle/core/resultsReadiness';

const pending = (revision = 'a'): IssueReadState => ({
	status: 'pending', revision, code: 'working', message: 'Проверка выполняется',
});
const ready = (revision = 'a'): IssueReadState => ({
	status: 'ready', revision, checkMode: 'all', project: () => assert.fail('Неожиданный запрос строк'), snapshot: () => ({ revision } as IssueReadSnapshot),
});
const failed: IssueReadState = { status: 'error', code: 'checkFailed', message: 'Проверка отменена' };

suite('Code Style MCP: ожидание готовности', () => {
	test('ID-042-08-0003/10-0002: ревизия одной инспекции и допуск только подтверждённых целей', () => {
		let refreshing = true, failed = false, revisions = 0;
		const checks: string[] = [];
		const settings = { rules: { a: { enabled: true }, b: { enabled: true } } };
		const rows = ['missing', 'denied', 'ok', 'denied', 'ok'].map((targetKey, index) => ({
			targetKey, sourceKey: 'source', ruleId: index === 4 ? 'b' : 'a', location: { uri: String(index) },
		}));
		const context = {
			instance: 'test',
			events: {
				knownProject: () => ({ project: { root: 'root' }, settings, paths: { roots: [{ key: 'source' }] },
					unconfirmed: [], directoryErrors: new Map() }),
				isRefreshing: () => refreshing, isReadingFile: () => false, projectError: () => failed && { code: 'failed' },
			},
			settings: { safeRead: () => ({ checkMode: 'changes', settings }), isApplying: () => false },
			modes: { readiness: () => ({ mode: 'changes' }) },
			rules: {
				list: () => { revisions++; return [{ id: 'a' }, { id: 'b' }, { id: 'off' }]; },
				revisionOf: (id: string) => { assert.notEqual(id, 'off'); return 1; },
				select: () => [{ sourceKinds: ['bsl'] }],
			},
			listRules: () => [], isUpdatingRule: () => false, scheduler: { hasWork: () => false },
			store: {
				projectGeneration: () => 1, resultRevision: () => 2,
				sourceScope: { snapshot: () => ({ valid: true, enabled: () => true, generation: () => 0 }) },
				checkScope: () => ({ mode: 'changes', git: {
					sources: [{ sourceKey: 'source', repositoryKeys: ['repo'] }], errors: [],
					repositories: [{ repositoryKey: 'repo', state: 'available' }],
				}, changed: { hasSource: () => true, allows: ({ targetKey }: typeof rows[number]) => {
					checks.push(targetKey);
					return targetKey === 'ok';
				} } }),
				coverageErrors: () => [], executeRead: (_query: unknown, projection: (view: ReadView) => unknown) =>
					projection({ getTarget: (row: typeof rows[number]) => row.targetKey === 'missing' ? undefined : row,
						pairRows: () => [], issueRows: () => [...rows, { ...rows[2], sourceKey: 'other' }, { ...rows[2], ruleId: 'off' }]
							.map(row => ({ field: (k: keyof typeof row) => row[k], full: () => row })),
					} as unknown as ReadView),
			},
		} as unknown as Parameters<typeof inspectIssueResults>[1];
		const inspect = (cursor = false) => inspectIssueResults('project', context, cursor);
		assert.equal(inspect().revision, undefined);
		const revision = inspect(true).revision;
		assert.ok(revision);
		refreshing = false;
		failed = true;
		assert.equal(inspect().revision, undefined);
		assert.equal(inspect(true).revision, revision);
		failed = false;
		const state = inspect();
		assert.equal(state.status, 'ready');
		const snapshot = state.snapshot();
		assert.equal(snapshot.revision, revision);
		assert.deepEqual(snapshot.issues, [rows[2], rows[4]]);
		assert.deepEqual([...snapshot.targets.keys()], ['ok']);
		assert.deepEqual(checks, ['denied', 'ok', 'denied']);
		assert.equal(revisions, 3);
	});

	test('ID-023-04-0013: параллельные читатели, единый deadline 60 с, повтор и оценка на границе', async () => {
		assert.equal(ISSUE_READ_TIMEOUT_MS, 60_000);
		let time = 0;
		let state = ready();
		const observer = new ResultsReadiness(undefined, () => time);
		const read = () => observer.read(() => state);
		try {
			const immediate = await read();
			assert.equal(immediate.status, 'ready');

			state = pending();
			const a = read(), b = read();
			time = 59_999;
			state = pending('b');
			await delay(60);
			time = 60_000;
			for (const result of await Promise.all([a, b])) {
				assert.deepEqual(result, { status: 'pending', checkMode: undefined, code: 'working', message: 'Проверка выполняется' });
			}

			const retry = read();
			time = 119_999;
			state = ready('b');
			assert.equal((await retry).status, 'ready');

			state = pending('b');
			const boundary = read();
			time += ISSUE_READ_TIMEOUT_MS;
			state = ready('b');
			assert.equal((await boundary).status, 'ready');

			state = pending('b');
			const cancelled = read();
			state = failed;
			assert.equal((await cancelled).status, 'error');
		} finally { observer.dispose(); }
	});

	test('ID-023-04-0012/0013: известная устаревшая ревизия, перечитывание и dispose', async () => {
		let time = 0, inspections = 0;
		let state = ready();
		const observer = new ResultsReadiness(60_000, () => time);
		const inspect = () => { inspections++; return state; };
		try {
			const first = await observer.read(inspect);
			assert.equal(first.status, 'ready');
			state = pending('b');
			assert.equal(first.isCurrent?.(), false);
			const before = inspections;
			const stale = await observer.read(inspect, 'a');
			assert.equal(stale.status, 'error');
			assert.equal(stale.code, 'staleCursor');
			assert.equal(inspections, before + 1);
			const retry = first.retry!();
			state = ready('b');
			const refreshed = await retry;
			assert.equal(refreshed.status, 'ready');
			assert.equal(refreshed.snapshot.revision, 'b');

			time = 60_000;
			state = ready('c');
			assert.equal((await first.retry!()).status, 'error');
			state = pending('c');
			const one = observer.read(inspect), two = observer.read(inspect);
			observer.dispose();
			for (const result of await Promise.all([one, two])) {
				assert.equal(result.status, 'error');
				assert.equal(result.code, 'serviceDisposed');
			}
			const atDispose = inspections;
			await delay(60);
			assert.equal(inspections, atDispose);
		} finally { observer.dispose(); }
	});
});
