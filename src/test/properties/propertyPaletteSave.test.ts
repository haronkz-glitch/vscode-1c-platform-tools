import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { choiceEdits } from '../../features/properties/choicePaletteFields';
import { requestSaveInActiveForm, SAVE_REQUEST_MESSAGE } from '../../features/editors/formPanels';
import {
	PROPERTY_PALETTE_FOCUSED,
	PROPERTY_PALETTE_VIEW_ID,
	PropertyPaletteViewProvider,
} from '../../features/properties/propertyPaletteView';

const EXTENSION_ROOT = vscode.Uri.file(path.resolve(__dirname, '../../..'));

/** Панель-заглушка: запоминает сообщения странице и даёт закрыть её. */
function fakeView(): {
	view: vscode.WebviewView;
	posted: unknown[];
	receive: (message: unknown) => void;
	dispose: () => void;
} {
	const posted: unknown[] = [];
	let handler: (message: unknown) => void = () => undefined;
	let onDispose: () => void = () => undefined;
	const webview = {
		options: {},
		html: '',
		asWebviewUri: (uri: vscode.Uri) => uri,
		cspSource: 'test-resource:',
		postMessage: (message: unknown) => {
			posted.push(message);
			return Promise.resolve(true);
		},
		onDidReceiveMessage: (listener: (message: unknown) => void) => {
			handler = listener;
			return { dispose: () => undefined };
		},
	};
	const view = {
		webview,
		onDidChangeVisibility: () => ({ dispose: () => undefined }),
		onDidDispose: (listener: () => void) => {
			onDispose = listener;
			return { dispose: () => undefined };
		},
	} as unknown as vscode.WebviewView;
	return {
		view,
		posted,
		receive: (message) => handler(message),
		dispose: () => onDispose(),
	};
}

suite('панель свойств: запись по Ctrl+S', () => {
	test('пока панель в фокусе, общее сохранение пишет в неё', async () => {
		const provider = new PropertyPaletteViewProvider(EXTENSION_ROOT);
		const { view, posted, receive, dispose } = fakeView();
		await provider.resolveWebviewView(view);
		try {
			receive({ type: 'focus' });
			posted.length = 0;

			requestSaveInActiveForm();

			assert.deepStrictEqual(posted, [SAVE_REQUEST_MESSAGE]);
		} finally {
			dispose();
		}
	});

	test('без фокуса панели общее сохранение её не трогает', async () => {
		const provider = new PropertyPaletteViewProvider(EXTENSION_ROOT);
		const { view, posted, dispose } = fakeView();
		await provider.resolveWebviewView(view);
		try {
			posted.length = 0;

			requestSaveInActiveForm();

			assert.deepStrictEqual(posted, []);
		} finally {
			dispose();
		}
	});

	test('страница пишет так же, как редактор свойств во вкладке', async () => {
		const provider = new PropertyPaletteViewProvider(EXTENSION_ROOT);
		const { view, dispose } = fakeView();
		await provider.resolveWebviewView(view);
		try {
			assert.ok(view.webview.html.includes("message.type === 'saveRequested'"));
			assert.ok(view.webview.html.includes('active.blur()'));
			assert.ok(view.webview.html.includes('saveBtn.click()'));
		} finally {
			dispose();
		}
	});

	test('поздняя пересборка палитры не заменяет сохранённые значения', async () => {
		const provider = new PropertyPaletteViewProvider(EXTENSION_ROOT);
		const { view, posted, receive, dispose } = fakeView();
		const saved = { title: 'Записано', groups: [] };
		let resolvePreview!: (state: typeof saved) => void;
		const preview = new Promise<typeof saved>(resolve => { resolvePreview = resolve; });
		await provider.resolveWebviewView(view);
		try {
			provider.show('metadata', { title: 'Показано', groups: [] }, async () => saved, () => preview);
			posted.length = 0;
			receive({ type: 'preview', edits: { typeSingle: 'xs:string' } });
			receive({ type: 'apply', edits: { typeSingle: 'xs:string' } });
			await new Promise<void>(resolve => setImmediate(resolve));
			resolvePreview({ title: 'Черновик', groups: [] });
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.deepStrictEqual(posted, [{ type: 'applied', ok: true, state: saved, savedDocument: false }]);
		} finally {
			dispose();
		}
	});

	test('запись заполнения сверяет версию черновика с актуальным файлом', () => {
		const latest = { generation: 'latest', readonly: false, parameters: [], links: [], fillFromData: false };
		const edits = { fillFromFillingValue: 'true' };
		assert.throws(() => choiceEdits(latest, { fillFromFillingValue: 'old' }, edits), /изменились на диске/);
		assert.strictEqual(choiceEdits(latest, { fillFromFillingValue: 'latest' }, edits).fillFromData, true);
	});

	test('Ctrl+S панели свойств идёт той же командой, что и у вкладки', () => {
		const pkg = JSON.parse(
			fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')
		) as {
			contributes: {
				commands: Array<{ command: string }>;
				keybindings: Array<{ command: string; key: string; when?: string }>;
			};
		};
		const binding = pkg.contributes.keybindings.find(
			(item) => item.command === '1c-platform-tools.editors.save'
		);

		assert.ok(binding, 'сочетание сохранения не объявлено');
		assert.strictEqual(binding.key, 'ctrl+s');
		assert.ok(binding.when?.includes(PROPERTY_PALETTE_VIEW_ID));
		assert.ok(binding.when?.includes(PROPERTY_PALETTE_FOCUSED));
		assert.ok(binding.when?.includes('1cMetadataObjectProperties'));
		assert.ok(binding.when?.includes('1cClusterObjectProperties'));
		assert.ok(binding.when?.includes('1cClusterAdminProperties'));
		assert.ok(binding.when?.includes('1cClusterConnections'));
		assert.ok(
			!pkg.contributes.commands.some((item) => item.command === '1c-platform-tools.properties.save')
		);
	});
});
