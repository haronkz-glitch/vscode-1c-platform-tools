import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { projectKeyOf, sourceKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { DependencySnapshot, RuleContext, RuleDefinition, RuleIssue, SourceRef } from '../../features/codeStyle/core/types';
import { filePath, fileUri } from '../../features/codeStyle/sources/projectSource';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { sourceDirectory } from '../../shared/objectPaths';
import { externalDirectory, externalEntry, sourceEntry, type SourceFormat } from '../../shared/projectLayout';
import { unusedContextMethods, effective, token } from './helpers';

const script = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'bsp-user-messages.js')) as {
	apiVersion: number;
	rule: RuleDefinition;
};
const optionTitles = {
	checkGlobalMessage: 'Глобальный вызов «Сообщить»',
	checkUserMessageConstructor: 'Создание «СообщениеПользователю»',
	checkDeprecatedBspCall: 'Устаревшая процедура БСП',
};
const defaults = Object.fromEntries(Object.entries(script.rule.options ?? {}).map(([id, option]) => [id, option.default]));
const server = 'ОбщегоНазначения.СообщитьПользователю';
const client = 'ОбщегоНазначенияКлиент.СообщитьПользователю';

interface ModuleFixture {
	name?: string;
	format?: SourceFormat;
	extension?: boolean;
	external?: 'processor' | 'report';
	relative?: string;
	description?: string;
}

function contextFor(lines: readonly string[], fixture: ModuleFixture = {},
	options: Partial<Record<keyof typeof optionTitles, boolean>> = {}): RuleContext {
	const { name, format = 'designer', extension = false, external, description } = fixture;
	const root = path.resolve('Проект проверки');
	const dir = path.join(root, 'Источник');
	const layoutRoot = { dir, format, name: 'Тестовые данные', isExtension: extension };
	const externalRoot = external && { dir, format, kind: external, name: 'ВнешнийОбъект', file: 'ВнешнийОбъект' };
	const sourceRoot = externalRoot ? externalDirectory(externalRoot) : sourceDirectory(layoutRoot);
	const projectKey = projectKeyOf(root);
	const sourceDescriptor = {
		projectKey, root: sourceRoot, kind: external ?? (extension ? 'extension' : 'configuration'), format,
		entry: externalRoot ? externalEntry(externalRoot) : sourceEntry(layoutRoot),
	} as const;
	const source: SourceRef = { ...sourceDescriptor, key: sourceKeyOf({ key: projectKey }, sourceDescriptor) };
	const ext = format === 'designer' ? 'Ext/Module.bsl' : 'Module.bsl';
	const module = fixture.relative ?? (name ? `CommonModules/${name}/${ext}` : 'Module.bsl');
	const file = path.join(sourceRoot, module);
	const uri = fileUri(file);
	const snapshot = { kind: 'bsl', uri, version: '1', text: lines.join('\n') } as const;
	function readRelated(related: string): Promise<DependencySnapshot>;
	function readRelated(related: string, readOptions: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
	async function readRelated(related: string, readOptions?: { readonly optional: true }): Promise<DependencySnapshot | undefined> {
		const relative = format === 'designer' ? `CommonModules/${name}.xml` : `CommonModules/${name}/${name}.mdo`;
		assert.ok(name, related);
		assert.equal(filePath(related), filePath(fileUri(path.join(sourceRoot, relative))));
		if (description === undefined && readOptions?.optional) { return undefined; }
		if (description === undefined) { throw Object.assign(new Error('Нет описания'), { code: 'ENOENT' }); }
		return { uri: related, text: description, version: '1' };
	}
	return {
		...unusedContextMethods,
		project: { key: projectKey, root, candidate: false, excludedRoots: [], layout: {
			...(extension || external ? {} : { configuration: layoutRoot }),
			extensions: extension ? [layoutRoot] : [], testExtensions: [], others: [],
			processors: externalRoot?.kind === 'processor' ? [externalRoot] : [],
			reports: externalRoot?.kind === 'report' ? [externalRoot] : [], testProcessors: [], externals: [], subProjects: [],
		} },
		target: { uri, sourceRoot, sourceKey: source.key, sourceKind: 'bsl', targetKey: targetKeyOf(source, 'bsl', file),
			projectKey, format, sourceVersion: snapshot.version },
		sourceVersion: snapshot.version,
		settings: { ...effective, options: { ...defaults, ...options } },
		cancellation: token,
		read: async () => snapshot,
		analyzeBsl: async () => analyzeBsl(snapshot, token),
		analyzeQueries: async () => assert.fail('Правило запросило анализ запросов'),
		analyzeQuerySemantics: async () => assert.fail('Правило запросило семантический анализ запросов'),
		readConfiguration: async () => assert.fail('Не требуется чтение конфигурации'),
		readRelated,
	};
}

type Context = 'client' | 'server' | 'shared' | 'unknown';
type ExpectedIssue = readonly [line: number, spelling: string, context?: Context];

async function assertIssues(lines: readonly string[], expected: readonly ExpectedIssue[], context = contextFor(lines)): Promise<void> {
	const issues = await script.rule.check(context);
	assert.ok(Array.isArray(issues), JSON.stringify(issues));
	assert.equal(issues.length, expected.length, JSON.stringify({ lines, issues }));
	for (const [index, [line, spelling, side]] of expected.entries()) {
		const character = lines[line].indexOf(spelling);
		assert.ok(character >= 0, spelling);
		const { fix, location, message }: RuleIssue = issues[index];
		assert.equal(fix, undefined);
		assert.deepEqual(location, { uri: context.target.uri, range: {
			start: { line, character }, end: { line, character: character + spelling.length },
		} });
		if (!side) { continue; }
		assert.equal(message.includes(client), side !== 'server', message);
		assert.equal(message.includes(server), side !== 'client', message);
		assert.equal(/вызывающ/u.test(message.toLowerCase()), side === 'shared', message);
		if (side === 'unknown') {
			assert.match(message, /на клиенте\s*[—–:-]?\s*(?:используйте\s+)?ОбщегоНазначенияКлиент\.СообщитьПользователю/iu);
			assert.match(message, /на сервере\s*[—–:-]?\s*(?:используйте\s+)?ОбщегоНазначения\.СообщитьПользователю/iu);
		}
	}
}

const mixed = [
	'Сообщить("Текст");',
	'Оповещение = Новый СообщениеПользователю;',
	'ОбщегоНазначенияКлиентСервер.СообщитьПользователю("Текст");',
];
const mixedIssues = [[0, 'Сообщить'], [1, 'СообщениеПользователю'], [2, 'СообщитьПользователю']] as const;

suite('Code Style: пользовательское правило bsp-user-messages', () => {
	test('CommonJS-модуль, предупреждение, Worker и три включённые опции', () => {
		const { rule, execution } = exportedRule(script);
		assert.equal(script.apiVersion, 1);
		assert.deepEqual(Object.keys(script).sort(), ['apiVersion', 'rule']);
		assert.deepEqual(
			[rule.id, rule.title, rule.area, rule.category, rule.sourceKinds, rule.defaultEnabled, rule.defaultSeverity, execution],
			['bsp-user-messages', 'Сообщения пользователю через БСП', 'bsl', 'style', ['bsl'], true, 'warning', 'worker'],
		);
		assert.equal(rule.fix, undefined);
		assert.deepEqual(
			Object.entries(rule.options ?? {}).map(([id, { type, title, default: value }]) => [id, type, title, value]),
			Object.entries(optionTitles).map(([id, title]) => [id, 'boolean', title, true]),
		);
	});

	test('Распознаёт точные имена на обоих языках только в коде и выделяет имя', async () => {
		await assertIssues([
			'    mEsSaGe // перенос вызова',
			'        ("Текст");',
			'    сОоБщИтЬ("Текст");',
			'    A = nEw',
			'        uSeRmEsSaGe();',
			'    Б = Новый СообщениеПользователю;',
			'    Б.Текст = "Поле"; Б.Сообщить();',
			'    оБщЕгОнАзНаЧеНиЯкЛиЕнТсЕрВеР',
			'        . сообщитьПОЛЬЗОВАТЕЛЮ',
			'        ("Текст");',
			`    ${server}("Текст"); ${client}("Текст");`,
			'    Объект.Message(); Объект.Сообщить(); Объект.СообщитьПользователю();',
			'    Объект.ОбщегоНазначенияКлиентСервер.СообщитьПользователю("Текст");',
			'    СообщитьОбОшибке(); MessageText(); Предупреждение("Текст");',
			'    A = Новый Тип(ТипСообщения); Вопрос("Текст", РежимДиалогаВопрос.ДаНет);',
			'    ПоказатьОповещениеПользователя("Текст");',
			'    // Сообщить("Текст"); New UserMessage;',
			'    Text = "Message(""Текст"");',
			'    |Новый СообщениеПользователю;";',
		], [[0, 'mEsSaGe'], [2, 'сОоБщИтЬ'], [4, 'uSeRmEsSaGe'], [5, 'СообщениеПользователю'], [8, 'сообщитьПОЛЬЗОВАТЕЛЮ']]);
	});

	test('Видимые локальные объявления и вызовы одноимённых процедур допустимы', async () => {
		await assertIssues([
			'Процедура ИспользоватьЛокальные()',
			'    Сообщить("Текст"); message("Текст");',
			'КонецПроцедуры',
			'Процедура сОоБщИтЬ(Текст)',
			'КонецПроцедуры',
			'Procedure MESSAGE(Text)',
			'EndProcedure',
		], []);
	});

	test('Учитывает директивы метода, место вызова и однозначные ветви формы', async () => {
		const lines = [
			'&НаКлиенте', 'Процедура Клиент()', ...mixed, 'КонецПроцедуры',
			'&AtServerNoContext', 'Procedure Сервер()', '    Message("Текст");', 'EndProcedure',
			'&НаКлиентеНаСервереБезКонтекста', 'Процедура ОбеСтороны()',
			'    Сообщить("Текст");',
			'#Если ТонкийКлиент Тогда',
			'    Сообщить("Текст");',
			'#ИначеЕсли МобильноеПриложениеСервер Тогда',
			'    Сообщить("Текст");',
			'#Иначе',
			'    Сообщить("Текст");',
			'#КонецЕсли',
			'КонецПроцедуры',
		];
		await assertIssues(lines, [
			[2, 'Сообщить', 'client'], [3, 'СообщениеПользователю', 'client'], [4, 'СообщитьПользователю', 'client'],
			[8, 'Message', 'server'], [12, 'Сообщить', 'shared'], [14, 'Сообщить', 'client'],
			[16, 'Сообщить', 'server'], [18, 'Сообщить', 'shared'],
		], contextFor(lines, { relative: 'CommonForms/Проверка/Ext/Form/Module.bsl' }));
	});

	test('Контекст общего модуля читается из описания и не следует из имени или флага вызова сервера', async () => {
		for (const [format, side, content] of [
			['designer', 'server', '<ClientManagedApplication>false</ClientManagedApplication><Server>true</Server><ServerCall>true</Server>'],
			['edt', 'client', '<clientManagedApplication>true</clientManagedApplication>'],
			['designer', 'unknown', undefined],
		] as const) {
			const lines = ['Процедура ВывестиНаКлиенте()', mixed[0], 'КонецПроцедуры'];
			const description = content === undefined ? undefined : format === 'edt'
				? `<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">${content}</mdclass:CommonModule>`
				: `<MetaDataObject><CommonModule><Properties>${content}</Properties></CommonModule></MetaDataObject>`;
			await assertIssues(lines, [[1, 'Сообщить', side]], contextFor(lines, { name: 'СвойМодульСервер', format, description }));
		}
	});

	test('Без директивы использует контекст известного вида модуля', async () => {
		const lines = ['Процедура Вывести()', mixed[0], 'КонецПроцедуры'];
		for (const [fixture, side] of [
			[{ relative: 'Ext/ManagedApplicationModule.bsl' }, 'client'],
			[{ relative: 'HTTPServices/Сервис/Ext/Module.bsl' }, 'server'],
			[{ external: 'processor', relative: 'Forms/Проверка/Ext/Form/Module.bsl' }, 'server'],
			[{ external: 'report', format: 'edt', relative: 'Commands/Открыть/CommandModule.bsl' }, 'server'],
		] as const) {
			await assertIssues(lines, [[1, 'Сообщить', side]], contextFor(lines, fixture));
		}
	});

	test('Препроцессор общего модуля сужает контекст только при однозначном условии', async () => {
		const conditions = [
			['#Если Сервер Тогда', 'shared'], ['#Если Клиент Тогда', 'shared'],
			['#If Server Then', 'shared'], ['#If Client Then', 'shared'], ['#If ThinClient Then', 'client'],
		] as const;
		const lines = ['Процедура Вывести()',
			...conditions.flatMap(([condition]) => [condition, mixed[0], '#КонецЕсли']), 'КонецПроцедуры'];
		const fixture = {
			name: 'Общий',
			description: '<MetaDataObject><CommonModule><Properties><ClientManagedApplication>true</ClientManagedApplication>' +
				'<Server>true</Server></Properties></CommonModule></MetaDataObject>',
		};
		await assertIssues(lines, conditions.map(([, side], index) => [2 + 3 * index, 'Сообщить', side]), contextFor(lines, fixture));
	});

	test('Исключает только тела перечисленных реализаций в общих модулях базовой конфигурации', async () => {
		for (const [name, procedure, format, extension, excluded] of [
			['ОбщегоНазначения', 'СообщитьПользователю', 'designer', false, true],
			['ОбщегоНазначенияКлиент', 'СообщитьПользователю', 'edt', false, true],
			['ОбщегоНазначенияКлиентСервер', 'СообщитьПользователю', 'designer', false, true],
			['ОбщегоНазначенияСлужебныйКлиентСервер', 'СообщениеПользователю', 'edt', false, true],
			['ОбщегоНазначенияНачисления', 'СообщитьПользователю', 'designer', false, false],
			['ОбщегоНазначения', 'СообщитьПользователю', 'designer', true, false],
		] as const) {
			const isFunction = procedure === 'СообщениеПользователю';
			const lines = [
				extension ? `&Вместо("${procedure}")` : '',
				`${isFunction ? 'Функция' : 'Процедура'} ${procedure}()`,
				...mixed,
				isFunction ? 'КонецФункции' : 'КонецПроцедуры',
				`Процедура ${procedure}Дополнение()`, mixed[0], 'КонецПроцедуры',
			];
			const inside: ExpectedIssue[] = excluded ? [] : mixedIssues.map(([line, word]) => [line + 2, word]);
			await assertIssues(lines, [...inside, [7, 'Сообщить']], contextFor(lines, { name, format, extension }));
		}
	});

	test('Опции независимы, при всех выключенных общий анализ не запрашивается', async () => {
		for (const [index, option] of Object.keys(optionTitles).entries()) {
			await assertIssues(mixed, mixedIssues.filter((_, current) => index !== current), contextFor(mixed, {}, { [option]: false }));
		}
		await assertIssues(mixed, [], {
			...contextFor(mixed, {}, { checkGlobalMessage: false, checkUserMessageConstructor: false, checkDeprecatedBspCall: false }),
			analyzeBsl: async () => assert.fail('При выключенных опциях анализатор не вызывается'),
		});
	});

	test('Запрашивает общий анализ один раз, передаёт штатный пропуск и учитывает отмену', async () => {
		const context = contextFor(mixed);
		let analysisCount = 0;
		await assertIssues(mixed, mixedIssues, {
			...context,
			analyzeBsl: async () => { analysisCount++; return context.analyzeBsl(); },
		});
		assert.equal(analysisCount, 1);
		assert.deepEqual(await script.rule.check(contextFor([...mixed, 'Text = "Unclosed'])), { status: 'skipped' });

		const cancellation = { ...token, isCancellationRequested: true };
		await assert.rejects(async () => script.rule.check({
			...context, cancellation, analyzeBsl: async () => assert.fail('Проверка уже отменена'),
		}), /отменена/iu);
		cancellation.isCancellationRequested = false;
		await assert.rejects(async () => script.rule.check({
			...context,
			cancellation,
			analyzeBsl: async () => {
				const analysis = await context.analyzeBsl();
				cancellation.isCancellationRequested = true;
				return analysis;
			},
		}), /отменена/iu);
	});
});
