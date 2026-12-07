import * as assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import * as vscode from 'vscode';
import { childNodeTabs, findChildNode } from '../../features/properties/childNodePropertiesSpec';
import { paletteGroupsFromSpec } from '../../features/properties/propertyPaletteSpec';
import { loadPropertyWebviewHtml } from '../../features/properties/propertyWebviewHtml';

const script = readFileSync(path.join(__dirname, '../../../resources/webview/codeStyle/property-diagnostics.js'), 'utf8');
const { renderPropertyDiagnostic, diagnosticAttribute, savedStructureDiagnosticKey, samePaletteDiagnosticTarget } =
	runInNewContext(`${script}\n({ renderPropertyDiagnostic, diagnosticAttribute, savedStructureDiagnosticKey, samePaletteDiagnosticTarget });`);

class Control {
	readonly dataset: { codeStyle?: string } = {};
	constructor(public title: string | null, readonly parentElement?: { closest(selector: string): Control | undefined }) {}
	getAttribute(name: string): string | null { return name === 'title' ? this.title : null; }
	setAttribute(name: string, value: string): void { if (name === 'title') { this.title = value; } }
	removeAttribute(name: string): void { if (name === 'title') { this.title = null; } }
}

suite('Webview: отображение диагностики свойств', () => {
	test('причины и severity меняются без потери исходной подсказки', () => {
		const control = new Control('Комментарий реквизита');
		renderPropertyDiagnostic(control, { state: 'warning', tooltip: 'Слишком широкая ссылка\nСмешаны ссылочные и нессылочные типы' });
		assert.strictEqual(control.dataset.codeStyle, 'warning');
		assert.strictEqual(control.title, 'Комментарий реквизита\nСлишком широкая ссылка\nСмешаны ссылочные и нессылочные типы\n' +
			'Подробнее в панели «1С: Code Style» → «Ошибки».');
		renderPropertyDiagnostic(control, { state: 'error', tooltip: 'Только первое замечание' });
		assert.strictEqual(control.dataset.codeStyle, 'error');
		assert.strictEqual(control.title, 'Комментарий реквизита\nТолько первое замечание\nПодробнее в панели «1С: Code Style» → «Ошибки».');
		renderPropertyDiagnostic(control, undefined);
		assert.strictEqual(control.dataset.codeStyle, undefined);
		assert.strictEqual(control.title, 'Комментарий реквизита');
	});

	test('снятие диагностики восстанавливает унаследованный title', () => {
		const parent = new Control('Комментарий строки');
		const control = new Control(null, { closest: () => parent });
		renderPropertyDiagnostic(control, { state: 'valid', tooltip: 'Свойство проверено' });
		assert.strictEqual(control.title, 'Комментарий строки\nСвойство проверено');
		renderPropertyDiagnostic(control, undefined);
		assert.strictEqual(control.title, null);
		assert.strictEqual(parent.title, 'Комментарий строки');
	});

	test('переименованная, удалённая и новая строки не получают результат сохранённой строки', () => {
		const row = { name: 'Имя', originalName: 'Имя', propertyKey: 'attributes["имя"].type' };
		const parent = { name: 'Товары', originalName: 'Товары' };
		assert.strictEqual(savedStructureDiagnosticKey(row, parent), row.propertyKey);
		assert.strictEqual(savedStructureDiagnosticKey({ ...row, name: 'ИМЯ' }, parent), undefined);
		assert.strictEqual(savedStructureDiagnosticKey({ ...row, deleted: true }, parent), undefined);
		assert.strictEqual(savedStructureDiagnosticKey(row, { ...parent, name: 'Услуги' }), undefined);
		assert.strictEqual(savedStructureDiagnosticKey({ name: 'Имя', originalName: '' }, parent), undefined);
		assert.strictEqual(diagnosticAttribute('attributes["<&"].type'), ' data-property-diagnostic="attributes[&quot;&lt;&amp;&quot;].type"');
	});

	test('сообщение палитры от другого проекта или одноимённого реквизита не применимо', () => {
		const target = { projectKey: 'a', uri: 'file:///owner.xml', propertyKey: 'tabularSections["товары"].attributes["имя"].type' };
		assert.ok(samePaletteDiagnosticTarget(target, { ...target }));
		assert.ok(!samePaletteDiagnosticTarget(target, { ...target, projectKey: 'b' }));
		assert.ok(!samePaletteDiagnosticTarget(target, { ...target, uri: 'file:///other.xml' }));
		assert.ok(!samePaletteDiagnosticTarget(target, { ...target, propertyKey: 'tabularSections["услуги"].attributes["имя"].type' }));
	});

	test('палитра гасит тип до blur и хранит черновик при внешней смене состава', async function () {
		this.timeout(20000);
		const extensionUri = vscode.Uri.file(path.join(__dirname, '../../..'));
		const panel = vscode.window.createWebviewPanel('testTypeDiagnostics', 'Тест типа реквизита', vscode.ViewColumn.Active, {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'resources', 'webview')],
		});
		const target = { projectKey: 'project', uri: 'file:///Document.xml', propertyKey: 'attributes["реквизит"].type' };
		const state = (type: Record<string, unknown>, fields: Record<string, { state: string; tooltip: string }>) => {
			const node = findChildNode({ attributes: [{ name: 'Реквизит', type }] }, 'attributes', 'Реквизит');
			return {
				title: 'Реквизит',
				groups: paletteGroupsFromSpec(childNodeTabs(true, node, [{ value: 'xs:string', label: 'Строка' }]), node),
				diagnostics: { target, fields },
			};
		};
		const initial = state({ types: ['xs:string'], stringQualifiers: { length: 10 } }, {
			typeSingle: { state: 'valid', tooltip: 'Тип проверен' },
		});
		const updated = state({ types: ['xs:string'], typeSets: ['cfg:AnyIBRef'] }, {
			typeText: { state: 'warning', tooltip: 'Широкая ссылка\nСмешаны типы' },
		});
		const setup = 'const testBridge = acquireVsCodeApi(); const posted = []; ' +
			'globalThis.acquireVsCodeApi = () => ({ postMessage: (message) => posted.push(message) });';
		const assertions = `
			try {
				const ensure = (ok, message) => { if (!ok) throw new Error(message); };
				const send = data => window.dispatchEvent(new MessageEvent('message', { data }));
				const control = key => document.querySelector('[data-property-key="' + key + '"]');
				const edit = (input, value) => {
					input.value = value;
					input.dispatchEvent(new Event('input', { bubbles: true }));
				};
				const initial = ${JSON.stringify(initial)};
				const updated = ${JSON.stringify(updated)};
				send({ type: 'state', state: structuredClone(initial), editable: true });
				const type = control('typeSingle');
				const length = control('typeLength');
				ensure(type.dataset.codeStyle === 'valid', 'Сохранённый тип получил отметку');
				length.focus();
				edit(length, '25');
				ensure(!type.dataset.codeStyle && document.activeElement === length, 'Тип погас сразу при вводе');
				edit(length, '10');
				ensure(type.dataset.codeStyle === 'valid', 'Отмена ввода восстановила подсветку');
				edit(length, '25');
				send({ type: 'savedFieldValues', state: structuredClone(updated) });
				ensure(control('typeLength') === length && document.activeElement === length && length.value === '25',
					'Смена типа в файле сохраняет контрол, фокус и черновик');
				ensure(!type.dataset.codeStyle, 'Старая версия не получила подсветку при внешней правке');
				const target = updated.diagnostics.target;
				send({ type: 'propertyDiagnostics', target, fields: {
					typeText: { ...updated.diagnostics.fields.typeText, state: 'error' },
				} });
				edit(length, '10');
				const wide = control('typeText');
				ensure(!control('typeLength') && wide.dataset.codeStyle === 'error'
					&& wide.title === 'Широкая ссылка\\nСмешаны типы\\nПодробнее в панели «1С: Code Style» → «Ошибки».'
					&& getComputedStyle(wide).boxShadow !== 'none',
					'Отмена черновика показывает новый состав, новый уровень и обе причины');
				send({ type: 'state', state: structuredClone(initial), editable: true });
				const nextLength = control('typeLength');
				edit(nextLength, '25');
				send({ type: 'savedFieldValues', state: structuredClone(updated) });
				send({ type: 'propertyDiagnostics', target, fields: {} });
				edit(nextLength, '10');
				const unmarked = control('typeText');
				ensure(unmarked.textContent.includes('AnyIBRef') && !unmarked.dataset.codeStyle && !unmarked.title,
					'Отмена черновика не возвращает предупреждение отключённого правила');
				const list = (types, summary, state) => ({
					title: 'Реквизит',
					groups: [{ title: 'Основные', rows: [{ key: 'types', label: 'Тип', kind: 'list', value: JSON.stringify(types), summary }] }],
					diagnostics: { target, fields: { types: { state, tooltip: 'Результат проверки типа' } } },
				});
				send({ type: 'state', state: list(['xs:string'], 'Строка', 'valid'), editable: true });
				const picker = control('types');
				ensure(picker.tagName === 'BUTTON' && picker.dataset.codeStyle === 'valid', 'Пикер получил диагностику типа');
				send({ type: 'savedFieldValues', state: list(['xs:string', 'xs:decimal'], 'Строка, Число', 'warning') });
				ensure(control('types') === picker && picker.textContent === 'Строка, Число' && picker.dataset.codeStyle === 'warning',
					'При внешней записи текст и диагностика обновились на самой кнопке');
				send({ type: 'listEdited', key: 'types', value: JSON.stringify(['xs:string']), summary: 'Строка' });
				ensure(!control('types').dataset.codeStyle, 'Пикер со своим черновиком не показывает диагностику сохранённого типа');
				send({ type: 'listEdited', key: 'types', value: JSON.stringify(['xs:string', 'xs:decimal']), summary: 'Строка, Число' });
				ensure(control('types').dataset.codeStyle === 'warning', 'Возврат к сохранённому составу восстановил диагностику');
				const choice = (generation) => ({
					title: 'Реквизит',
					groups: [{ title: 'Заполнение', rows: [{ key: 'fillValue', label: 'Значение', kind: 'list', generation, value: '0' }] }],
					diagnostics: { target, fields: {} },
				});
				send({ type: 'state', state: choice('old'), editable: true });
				control('fillValue').click();
				ensure(posted.at(-1).generation === 'old', 'Диалог открылся на старой версии файла');
				send({ type: 'savedFieldValues', state: choice('fresh') });
				send({ type: 'listEdited', key: 'fillValue', value: '1', summary: '1', generation: 'old' });
				send({ type: 'saveRequested' });
				ensure(posted.at(-1).generations.fillValue === 'old', 'Поздний результат диалога сохранил версию черновика');
				send({ type: 'listEdited', key: 'fillValue', value: '0', summary: '0', generation: 'old' });
				control('fillValue').click();
				ensure(posted.at(-1).generation === 'fresh', 'Новый диалог открылся на обновлённой версии файла');
				testBridge.postMessage({ result: 'ok' });
			} catch (error) { testBridge.postMessage({ result: String(error.stack || error) }); }
		`;
		try {
			const html = await loadPropertyWebviewHtml(panel.webview, extensionUri, 'property-palette.html');
			const result = new Promise<string>(resolve => panel.webview.onDidReceiveMessage(message => {
				if (message.result) { resolve(message.result); }
			}));
			panel.webview.html = html.replace('script-src ', "script-src 'nonce-test' ")
				.replace('</head>', () => `<script nonce="test">${setup}</script></head>`)
				.replace('</body>', () => `<script nonce="test">${assertions}</script></body>`);
			assert.strictEqual(await result, 'ok');
		} finally {
			panel.dispose();
		}
	});
});
