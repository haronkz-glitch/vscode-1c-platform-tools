import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { projectKeyOf, sourceKeyOf, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { DependencySnapshot, RuleContext, RuleDefinition, RuleIssue, SourceRef } from '../../features/codeStyle/core/types';
import { filePath, fileUri } from '../../features/codeStyle/sources/projectSource';
import { sourceDirectory } from '../../shared/objectPaths';
import { sourceEntry, type SourceFormat } from '../../shared/projectLayout';
import { unusedContextMethods, effective, token } from './helpers';

const { rule } = createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', 'bsp-predefined-values.js')) as {
	rule: RuleDefinition;
};
const call = 'ПредопределенноеЗначение';
const lookup = `${call}(Имя);`;
const clientDescription = '<ClientManagedApplication>true</ClientManagedApplication>';
const formModule = 'CommonForms/Проверка/Ext/Form/Module.bsl';

interface ModuleFixture {
	name?: string;
	format?: SourceFormat;
	extension?: boolean;
	relative?: string;
	properties?: string;
}

function contextFor(lines: readonly string[], fixture: ModuleFixture = {}): RuleContext {
	const { name, format = 'designer', extension = false, relative, properties } = fixture;
	const root = path.resolve('Проект проверки');
	const layoutRoot = { dir: path.join(root, 'Источник'), format, name: 'Проверка', isExtension: extension };
	const sourceRoot = sourceDirectory(layoutRoot);
	const projectKey = projectKeyOf(root);
	const sourceDescriptor = { projectKey, root: sourceRoot, kind: extension ? 'extension' : 'configuration', format,
		entry: sourceEntry(layoutRoot) } as const;
	const source: SourceRef = { ...sourceDescriptor, key: sourceKeyOf({ key: projectKey }, sourceDescriptor) };
	const file = path.join(sourceRoot, relative ?? `CommonModules/${name}/${format === 'designer' ? 'Ext/' : ''}Module.bsl`);
	const uri = fileUri(file);
	const snapshot = { kind: 'bsl', uri, version: '1', text: lines.join('\n') } as const;
	function readRelated(related: string): Promise<DependencySnapshot>;
	function readRelated(related: string, options: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
	async function readRelated(related: string, options?: { readonly optional: true }): Promise<DependencySnapshot | undefined> {
		assert.ok(name, related);
		const descriptionPath = format === 'designer' ? `CommonModules/${name}.xml` : `CommonModules/${name}/${name}.mdo`;
		assert.equal(filePath(related), filePath(fileUri(path.join(sourceRoot, descriptionPath))));
		if (properties === undefined && options?.optional) { return undefined; }
		assert.notEqual(properties, undefined);
		const text = format === 'designer' ? `<MetaDataObject><CommonModule><Properties>${properties}</Properties></CommonModule></MetaDataObject>`
			: `<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">${properties}</mdclass:CommonModule>`;
		return { uri: related, text, version: '1' };
	}
	return {
		...unusedContextMethods,
		project: { key: projectKey, root, candidate: false, excludedRoots: [], layout: {
			configuration: extension ? undefined : layoutRoot,
			extensions: extension ? [layoutRoot] : [], testExtensions: [], others: [], processors: [], reports: [],
			testProcessors: [], externals: [], subProjects: [],
		} },
		target: { uri, sourceRoot, sourceKey: source.key, sourceKind: 'bsl', targetKey: targetKeyOf(source, 'bsl', file),
			projectKey, format, sourceVersion: snapshot.version },
		sourceVersion: snapshot.version,
		settings: effective,
		cancellation: token,
		read: async () => snapshot,
		analyzeBsl: async () => analyzeBsl(snapshot, token),
		analyzeQueries: async () => assert.fail('Правило запросило анализ запросов'),
		analyzeQuerySemantics: async () => assert.fail('Правило запросило семантический анализ запросов'),
		readConfiguration: async () => assert.fail('Свойства конфигурации не требуются'),
		readRelated,
	};
}

async function assertIssues(lines: readonly string[], expected: readonly number[], context: RuleContext, spelling = call): Promise<void> {
	const result = await rule.check(context);
	assert.ok(Array.isArray(result), JSON.stringify(result));
	const issues: readonly RuleIssue[] = result;
	assert.deepEqual(issues.map(({ location }) => location), expected.map(line => {
		const character = lines[line].indexOf(spelling);
		assert.ok(character >= 0, lines[line]);
		return { uri: context.target.uri, range: { start: { line, character }, end: { line, character: character + spelling.length } } };
	}), JSON.stringify(lines));
	for (const issue of issues) {
		assert.equal(issue.fix, undefined);
		assert.match(issue.message, /ОбщегоНазначенияКлиент\.ПредопределенныйЭлемент/u);
	}
}

suite('Code Style: пользовательское правило bsp-predefined-values', () => {
	for (const [spelling, first, second, header, returnWord, end] of [
		['пРеДоПрЕдЕлЕнНоЕзНаЧеНиЕ', '"Перечисление.Состояния.Утвержден"', '"Справочник.Товары.ПустаяСсылка"',
			['&НаКлиенте', 'Функция Получить()'], 'Возврат', 'КонецФункции'],
		['pReDeFiNeDvAlUe', '"BusinessProcess.Approval.RoutePoint.Review"', 'Prefix + Name',
			['&AtClient', 'Function GetValue()'], 'Return', 'EndFunction'],
	] as const) {
		test(`Выделяет только имя ${spelling} независимо от аргумента вызова`, async () => {
			const lines = [...header, `    A = ${spelling} // перенос вызова`, `        (${first});`,
				`    ${returnWord} ${spelling}(${second});`, end];
			await assertIssues(lines, [2, 4], contextFor(lines, { relative: formModule }), spelling);
		});
	}

	test('Учитывает подтверждённый клиентский контекст и пропускает допустимые конструкции', async () => {
		const methods = [
			'&AtServerNoContext', 'Procedure ServerMethod()', lookup, 'EndProcedure',
			'&НаКлиентеНаСервереБезКонтекста', 'Процедура ОбеСтороны()', lookup, 'КонецПроцедуры',
			'&НаКлиенте', 'Процедура Клиент()', lookup,
			'    ОбщегоНазначенияКлиент.ПредопределенныйЭлемент(Имя);',
			'    Объект.', `        ${lookup}`,
			'    PredefinedValue(Имя);',
			`    S = "${lookup}"; // ${lookup}`,
			`    ${call}Обертка(Имя);`,
			'КонецПроцедуры',
			'&НаКлиенте', 'Функция PREDEFINEDVALUE(Имя)', 'КонецФункции',
		];
		await assertIssues(methods, [10], contextFor(methods, { relative: formModule }));

		const contexts = [
			[{ relative: 'Ext/ManagedApplicationModule.bsl' }, [1]],
			[{ name: 'СвойСервер', format: 'edt', properties: '<clientManagedApplication>true</clientManagedApplication>' }, [1]],
			[{ name: 'СвойКлиент', properties: '<Server>true</Server><ServerCall>true</ServerCall>' }, []],
			[{ name: 'Клиент', properties: undefined }, []],
		] as const;
		const lines = ['Процедура Выполнить()', lookup, 'КонецПроцедуры'];
		for (const [fixture, expected] of contexts) {
			await assertIssues(lines, expected, contextFor(lines, fixture));
		}

		const branches = ['Процедура Выполнить()',
			...['#If Client Then', '#Если Клиент Тогда', '#If Server Then', '#Если Сервер Тогда'].flatMap(condition =>
				[condition, lookup, '#EndIf']),
			'#Если ТонкийКлиент Тогда', lookup, '#Иначе', lookup, '#КонецЕсли', 'КонецПроцедуры',
		];
		await assertIssues(branches, [14], contextFor(branches, {
			name: 'Общий', properties: `${clientDescription}<Server>true</Server>`,
		}));
		await assertIssues(branches, [], contextFor(branches, {
			name: 'ОбщийОбычногоПриложения', properties: '<ClientOrdinaryApplication>true</ClientOrdinaryApplication><Server>true</Server>',
		}));

		const thinClientBranch = ['#If ThinClient Then', lookup, '#EndIf'];
		const form = [...thinClientBranch, 'Процедура Выполнить()', ...thinClientBranch, 'КонецПроцедуры'];
		await assertIssues(form, [1], contextFor(form, { relative: formModule }));

		const external = ['Процедура Выполнить()', lookup,
			'#Если ВнешнееСоединение Тогда', lookup, '#Иначе', lookup, '#КонецЕсли', 'КонецПроцедуры',
		];
		await assertIssues(external, [5], contextFor(external, {
			name: 'Общий', properties: `${clientDescription}<ExternalConnection>true</ExternalConnection>`,
		}));
	});

	test('Исключает только тело исходной функции БСП базовой конфигурации', async () => {
		for (const [name, format, extension, excluded] of [
			['ОбщегоНазначенияКлиент', 'designer', false, true],
			['оБщегОНазначениЯКлиент', 'edt', false, true],
			['ОбщегоНазначенияКлиентСлужебный', 'designer', false, false],
			['ОбщегоНазначенияКлиент', 'designer', true, false],
		] as const) {
			const lines = [
				'&AtClient', extension ? '&Before("ПредопределенныйЭлемент")' : '',
				'Функция прЕДОпределенныйЭлемент(Имя)', lookup, 'КонецФункции',
				'&AtClient', 'Функция ПредопределенныйЭлементОбертка(Имя)', lookup, 'КонецФункции',
			];
			const properties = format === 'edt' ? '<clientManagedApplication>true</clientManagedApplication>' : clientDescription;
			await assertIssues(lines, excluded ? [7] : [3, 7], contextFor(lines, { name, format, extension, properties }));
		}
	});

	test('Один раз запрашивает общий анализ, передаёт штатный пропуск и учитывает отмену', async () => {
		const context = contextFor(['&AtClient', 'Procedure Text()', lookup, '    S = "Незавершённая строка', 'EndProcedure'],
			{ relative: formModule });
		let analyses = 0;
		assert.deepEqual(await rule.check({ ...context, analyzeBsl: async () => { analyses++; return context.analyzeBsl(); } }),
			{ status: 'skipped' });
		assert.equal(analyses, 1);

		const ready = contextFor(['&AtClient', 'Procedure Text()', lookup, 'EndProcedure'], { relative: formModule });
		const cancellation = { ...token, isCancellationRequested: false };
		await assert.rejects(async () => rule.check({ ...ready, cancellation, analyzeBsl: async () => {
			const analysis = await ready.analyzeBsl();
			cancellation.isCancellationRequested = true;
			return analysis;
		} }), /отменена/iu);
	});
});
