import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as cache from '../../features/codeStyle/cache/cache';
import { loadSubject } from './loadSubject';
import { issuedTicket, environment, rule, type Environment } from './helpers';
import * as identity from '../../features/codeStyle/core/identity';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import * as presentation from '../../features/codeStyle/presentation/rulePresentation';
import type { CodeStyleEditorIssueDecorations } from '../../features/codeStyle/presentation/editorIssueDecorations';
import type { Issue, Severity } from '../../features/codeStyle/contracts/diagnostics';

suite('Code Style: декорации редактора', () => {
	let e: Environment;
	let instance: CodeStyleEditorIssueDecorations;
	let visible: vscode.TextEditor[];
	let theme: vscode.ColorThemeKind;
	let visibleChanged: vscode.EventEmitter<readonly vscode.TextEditor[]>;
	let textChanged: vscode.EventEmitter<vscode.TextDocumentChangeEvent>;
	let themeChanged: vscode.EventEmitter<vscode.ColorTheme>;
	let styles: { options: vscode.DecorationRenderOptions; disposed: boolean }[];
	let document: vscode.TextDocument;
	let calls: Map<vscode.TextEditorDecorationType, readonly vscode.DecorationOptions[]>;
	let applicationCount: number;
	const options = () => [...calls.values()].flat();
	const range = (startLine: number, start: number, endLine: number, end: number) => ({
		start: { line: startLine, character: start }, end: { line: endLine, character: end },
	});
	const issue = (id: string, location: ReturnType<typeof range>, severity: Severity = 'warning', ruleId = 'test-a'): Issue => ({
		...e.issue(id, ruleId), severity, location: { uri: e.target.uri, range: location },
	});
	const editor = (doc: vscode.TextDocument, target = calls) => ({ document: doc,
		setDecorations: (type: vscode.TextEditorDecorationType, values: readonly vscode.DecorationOptions[]) => {
			applicationCount++; target.set(type, values);
		},
	}) as unknown as vscode.TextEditor;
	setup(async () => {
		e = await environment();
		await e.write('CommonModules/Test/Ext/Module.bsl', 'Организация Резервуар\n😀x\n\nx😀');
		document = await vscode.workspace.openTextDocument(vscode.Uri.parse(e.target.uri));
		calls = new Map();
		applicationCount = 0;
		visible = [editor(document)];
		theme = vscode.ColorThemeKind.Dark;
		styles = [];
		visibleChanged = new vscode.EventEmitter();
		textChanged = new vscode.EventEmitter();
		themeChanged = new vscode.EventEmitter();
		const window = Object.create(vscode.window);
		Object.defineProperties(window, {
			visibleTextEditors: { get: () => visible }, activeColorTheme: { get: () => ({ kind: theme }) },
			onDidChangeVisibleTextEditors: { value: visibleChanged.event }, onDidChangeActiveColorTheme: { value: themeChanged.event },
			createTextEditorDecorationType: { value: (value: vscode.DecorationRenderOptions) => {
				const item = { options: value, disposed: false }; styles.push(item);
				const decoration = { key: String(styles.length), dispose: () => { item.disposed = true; calls.delete(decoration); } };
				return decoration;
			} },
		});
		const workspace = Object.create(vscode.workspace);
		Object.defineProperty(workspace, 'onDidChangeTextDocument', { value: textChanged.event });
		const subject = await loadSubject<typeof import('../../features/codeStyle/presentation/editorIssueDecorations')>(
			'presentation/editorIssueDecorations.ts', { vscode: { ...vscode, window, workspace },
				'../cache/cache': cache, '../core/identity': identity, '../contracts/diagnostics': diagnostics, './rulePresentation': presentation });
		instance = new subject.CodeStyleEditorIssueDecorations(e.store, id => id === 'missing' ? undefined : rule(id, {
			title: 'Название', description: 'Полное описание', references: [
				{ title: 'Стандарт', url: 'https://example.com/rule', points: ['1.2'] },
				{ title: 'Недопустимо', url: 'command:bad' },
			],
		}));
	});
	teardown(async () => {
		instance?.dispose(); visibleChanged.dispose(); textChanged.dispose(); themeChanged.dispose();
		await e.cleanup();
	});
	test('T33-01: точные и совпадающие диапазоны, компактные безопасные подсказки', async () => {
		const a = issue('[ссылка](command:bad)', range(0, 0, 0, 11));
		const b = issue('Второе', range(0, 0, 0, 11), 'error', 'test-b');
		const c = { ...issue('Частичное', range(0, 5, 0, 15)), area: 'queries' as const,
			relatedLocations: [{ uri: e.target.uri, range: range(3, 0, 3, 1) }] };
		const getIssues = e.store.getIssues.bind(e.store);
		e.store.getIssues = filter => [...getIssues(filter), { ...issue('метаданные', range(0, 16, 0, 17)), sourceKind: 'metadata' }];
		assert.ok(await e.store.commit(await e.ticket(), [a, c]));
		assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [b]));
		assert.equal(options().length, 2);
		const winning = [...calls].find(([, values]) => values.some(value => value.range.start.character === 0))![0];
		assert.equal((styles[Number(winning.key) - 1].options.borderColor as vscode.ThemeColor).id, 'editorError.foreground');
		const same = options().find(value => value.range.start.character === 0)!;
		assert.equal(same.range.end.character, 11);
		const hover = same.hoverMessage as vscode.MarkdownString[];
		assert.equal(hover.length, 2);
		const text = hover.map(value => value.value.replaceAll('&nbsp;', ' ')).join('\n');
		for (const expected of ['1C Code Style', 'Название', 'test-a', 'test-b', 'Стандарт', '1.2', 'https://example.com/rule']) {
			assert.ok(text.includes(expected), `${expected}: ${text}`);
		}
		assert.ok(!text.includes('Полное описание'));
		assert.ok(!text.includes('[ссылка](command:bad)'));
		assert.ok(hover.every(value => !value.isTrusted));
		assert.ok(presentation.ruleTooltip('test-a', rule('test-a', { description: 'Полное описание' })).value.includes('Полное&nbsp;описание'));
		assert.equal(options().find(value => value.range.start.character === 5)?.range.end.character, 15);
		assert.ok(await e.store.commit(await e.ticket(2, 'test-b'), []));
		assert.equal((options().find(value => value.range.start.character === 0)?.hoverMessage as vscode.MarkdownString[]).length, 1);
		assert.equal(calls.get(winning)?.length, 0);
		const remaining = [...calls].find(([, values]) => values.some(value => value.range.start.character === 0))![0];
		assert.equal((styles[Number(remaining.key) - 1].options.borderColor as vscode.ThemeColor).id, 'editorWarning.foreground');
	});
	test('T33-01: отсутствие определения и чужая основная локация', async () => {
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1', 'test-b': 'r1', missing: 'r1' });
		const otherUri = vscode.Uri.file(await e.write('Other.bsl')).toString();
		const missing = issue('нет определения', range(0, 0, 0, 2), 'information', 'missing');
		const elsewhere = { ...issue('чужая локация', range(0, 3, 0, 5), 'information', 'missing'),
			location: { uri: otherUri, range: range(0, 3, 0, 5) } };
		assert.ok(await e.store.commit(await e.ticket(1, 'missing'), [missing, elsewhere]));
		assert.equal(options().length, 1);
		const hover = (options()[0].hoverMessage as vscode.MarkdownString[])[0].value;
		assert.ok(hover.includes('missing') && hover.includes('нет&nbsp;определения'));
		assert.ok(!hover.includes('Открыть стандарт'));
	});
	test('T33-02: точка, пустая строка, UTF-16 и некорректные границы', async () => {
		const inputs = [issue('строка', range(0, 1, 0, 4)), issue('много строк', range(0, 2, 1, 1)),
			issue('символ справа', range(1, 0, 1, 0)), issue('конец', range(1, 3, 1, 3)),
			issue('пусто', range(2, 0, 2, 0)), issue('за концом', range(1, 4, 1, 4)),
			issue('внутри пары', range(3, 2, 3, 2)), issue('конец пары', range(3, 3, 3, 3)),
			issue('некорректная строка', range(20, 0, 20, 0)), issue('обратный', range(0, 8, 0, 2))];
		const original = structuredClone(inputs);
		assert.ok(await e.store.commit(await e.ticket(), inputs));
		const ranges = options().map(value => [value.range.start.line, value.range.start.character, value.range.end.line, value.range.end.character]);
		assert.deepEqual(ranges.sort(), [[0, 1, 0, 4], [0, 2, 1, 1], [1, 0, 1, 2], [1, 2, 1, 3], [3, 1, 3, 3]].sort());
		assert.deepEqual(inputs, original);
	});
	test('T33-04: подтверждение пакета, замена, invalidation и dirty', async () => {
		assert.equal(options().length, 0);
		const entries = await Promise.all(['test-a', 'test-b'].map(async (id, index) => ({
			ticket: await e.ticket(1, id), status: 'completed' as const,
			issues: [issue(id, range(0, index * 3, 0, index * 3 + 2), 'warning', id)],
		})));
		assert.ok((await e.store.commitTarget(entries)).every(result => result.applied));
		assert.equal(options().length, 2);
		assert.ok(e.store.fail(await e.ticket(2, 'test-a'), 'error'));
		assert.equal(options().length, 1);
		assert.ok(await e.store.commit(await e.ticket(3, 'test-a'), [issue('исправлено', range(0, 0, 0, 2))]));
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1', 'test-b': 'r2' });
		assert.equal(options().length, 1);
		assert.ok((options()[0].hoverMessage as vscode.MarkdownString[])[0].value.includes('исправлено'));
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1', 'test-b': 'r1' });
		assert.ok(await e.store.commit(await e.ticket(4, 'test-a'), []));
		assert.equal(options().length, 0);
		e.store.invalidateUri(e.target.uri);
		assert.equal(options().length, 0);
		const cancellation = new vscode.CancellationTokenSource();
		cancellation.cancel();
		assert.equal(await e.store.commit({ ...await e.ticket(5), cancellation: cancellation.token }, [issue('отменено', range(0, 0, 0, 2))]), false);
		cancellation.dispose();
		assert.equal(options().length, 0);
		assert.ok(await e.store.commit(await e.ticket(6), [issue('новое', range(0, 0, 0, 2))]));
		assert.equal(options().length, 1);
		const dirty = Object.create(document) as vscode.TextDocument;
		Object.defineProperty(dirty, 'isDirty', { value: true });
		visible = [editor(dirty)];
		textChanged.fire({ document: dirty, contentChanges: [], reason: undefined });
		assert.equal(options().length, 0);
		e.store.invalidateUri(e.target.uri);
		visible = [editor(document)];
		visibleChanged.fire(visible);
		assert.equal(options().length, 0);
		assert.ok(await e.store.commit(await e.ticket(7), [issue('явная проверка', range(0, 0, 0, 2))]));
		assert.equal(options().length, 1);
		e.store.removeSources(e.project.key, [e.target.sourceKey]);
		assert.equal(options().length, 0);
	});
	test('T33-03: split получает данные одним запросом; закрытый файл не читается', async () => {
		const otherCalls = new Map<vscode.TextEditorDecorationType, readonly vscode.DecorationOptions[]>();
		const shortCalls: typeof calls = new Map();
		const short = Object.create(document) as vscode.TextDocument;
		Object.defineProperty(short, 'lineAt', { value: () => ({ text: 'x' }) });
		visible = [editor(document), editor(document, otherCalls), editor(short, shortCalls)];
		const builds: vscode.TextDocument[] = [];
		const build = instance['buildDecorations'].bind(instance);
		instance['buildDecorations'] = (doc, issues) => { builds.push(doc); return build(doc, issues); };
		let queries: string[] = [];
		const getIssues = e.store.getIssues.bind(e.store);
		e.store.getIssues = filter => {
			assert.equal(filter?.status, 'current');
			queries.push(filter.uri!);
			return getIssues(filter);
		};
		const checkRefresh = () => {
			assert.deepEqual(queries, [identity.canonicalFileUri(e.target.uri)]);
			assert.equal(builds.length, 2);
			assert.equal(builds[0], document);
			assert.equal(builds[1], short);
			queries = [];
			builds.length = 0;
		};
		visibleChanged.fire(visible);
		checkRefresh();
		assert.equal(options().length, 0);
		assert.ok(await e.store.commit(await e.ticket(), [issue('one', range(0, 0, 0, 2))]));
		checkRefresh();
		assert.equal(options().length, 1);
		assert.equal([...otherCalls.values()].flat().length, 1);
		assert.equal([...otherCalls.values()].flat()[0], options()[0]);
		assert.ok(shortCalls.size);
		assert.equal([...shortCalls.values()].flat().length, 0);
		visibleChanged.fire(visible);
		checkRefresh();
		const otherUri = vscode.Uri.file(await e.write('Other.bsl')).toString();
		const base = await e.ticket(2);
		const target = { ...base.target, uri: otherUri, targetKey: base.target.targetKey + '-other' };
		const ticket = issuedTicket(e.store, { ...base, target, sourceVersion: await persistedVersion(otherUri) });
		const otherIssue = { ...e.issue('закрытый'), targetKey: target.targetKey, location: { uri: otherUri, range: range(0, 0, 0, 2) } };
		assert.ok(await e.store.commit(ticket, [otherIssue]));
		assert.deepEqual(queries, []);
		visible = [];
		visibleChanged.fire(visible);
		visible = [editor(document)];
		visibleChanged.fire(visible);
		assert.equal(options().length, 1);
	});
	test('T33-03: файловые BSL без зависимости от languageId и изоляция соседних редакторов', async () => {
		const upper = await vscode.workspace.openTextDocument(vscode.Uri.file(await e.write('Upper.BSL')));
		const text = await vscode.workspace.openTextDocument(vscode.Uri.file(await e.write('Other.txt')));
		const virtual = Object.create(document) as vscode.TextDocument;
		Object.defineProperty(virtual, 'uri', { value: vscode.Uri.parse('git:/example.bsl') });
		const noLanguage = Object.create(upper) as vscode.TextDocument;
		Object.defineProperty(noLanguage, 'languageId', { value: 'plaintext' });
		const upperCalls = new Map<vscode.TextEditorDecorationType, readonly vscode.DecorationOptions[]>();
		const ignored = new Map<vscode.TextEditorDecorationType, readonly vscode.DecorationOptions[]>();
		visible = [editor(document), editor(noLanguage, upperCalls), editor(text, ignored), editor(virtual, ignored)];
		const queries: string[] = [];
		const getIssues = e.store.getIssues.bind(e.store);
		e.store.getIssues = filter => { queries.push(filter?.uri ?? ''); return getIssues(filter); };
		visibleChanged.fire(visible);
		assert.deepEqual(queries.sort(), [identity.canonicalFileUri(e.target.uri), identity.canonicalFileUri(upper.uri.toString())].sort());
		assert.equal(ignored.size, 0);
		assert.equal([...upperCalls.values()].flat().length, 0);
		upperCalls.clear(); queries.length = 0;
		assert.ok(await e.store.commit(await e.ticket(), [issue('one', range(0, 0, 0, 2))]));
		assert.deepEqual(queries, [identity.canonicalFileUri(e.target.uri)]);
		assert.equal(upperCalls.size, 0);
	});
	test('T33-06: цвета и форма для четырёх тем, смена темы и освобождение', async () => {
		assert.ok(await e.store.commit(await e.ticket(), [issue('one', range(0, 0, 0, 2), 'hint')]));
		for (const kind of [vscode.ColorThemeKind.Light, vscode.ColorThemeKind.Dark,
			vscode.ColorThemeKind.HighContrast, vscode.ColorThemeKind.HighContrastLight]) {
			theme = kind;
			themeChanged.fire({ kind });
			const colors = styles.filter(item => !item.disposed).map(item => (item.options.borderColor as vscode.ThemeColor).id);
			assert.deepEqual(colors.sort(), ['editorError.foreground', 'editorWarning.foreground', 'editorInfo.foreground',
				kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight
					? 'editorHint.border' : 'editorHint.foreground'].sort());
			for (const style of styles.filter(item => !item.disposed)) {
				assert.equal(style.options.borderStyle, 'dashed');
				assert.equal(style.options.borderWidth, '0 0 1px 0');
				assert.equal(style.options.isWholeLine, false);
				assert.equal(style.options.rangeBehavior, vscode.DecorationRangeBehavior.ClosedClosed);
			}
			assert.equal(options().length, 1);
		}
		instance.dispose();
		assert.ok(styles.every(item => item.disposed));
		const count = applicationCount;
		visibleChanged.fire(visible);
		themeChanged.fire({ kind: vscode.ColorThemeKind.Dark });
		assert.equal(applicationCount, count);
	});
});
