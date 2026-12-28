import { callbackEngine } from './callbackEngine';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import type { MetadataProperties, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { dbObjectAnyRefTypeRule as anyRef } from '../../features/codeStyle/rules/metadata/db-object-anyref-type.check';
import { dbObjectRefNonRefTypeRule as rule } from '../../features/codeStyle/rules/metadata/db-object-ref-non-ref-type.check';
import { registerRules } from '../../features/codeStyle/rules/registerRules';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { issuedTicket, environment, token } from './helpers';
import { ruleCancellation } from './ruleCancellation';
import { checked, context, ownerDto, taskDto, typeDto } from './storedFieldTypesHelpers';

const catalog = 'cfg:CatalogRef.Номенклатура';
const document = 'cfg:DocumentRef.Заказ';
const defined = 'cfg:DefinedType.Неизвестный';
const propertyKey = 'attributes["поле"].type';

suite('Code Style: db-object-ref-non-ref-type', () => {
	test('Регистрирует самостоятельное правило metadata/performance без опций и исправления', () => {
		const registry = new RuleRegistry();
		registerRules(registry);
		assert.equal(registry.get('db-object-ref-non-ref-type'), rule);
		assert.equal(rule.title, 'Смешение ссылочных и нессылочных типов реквизита');
		assert.equal(rule.area, 'metadata');
		assert.equal(rule.category, 'performance');
		assert.equal(rule.defaultSeverity, 'warning');
		assert.equal(rule.defaultEnabled, true);
		assert.deepEqual(rule.sourceKinds, ['metadata']);
		assert.deepEqual(rule.requires, ['read', 'checkCancellation']);
		assert.equal(rule.options, undefined);
		assert.equal(rule.fix, undefined);
	});

	const examples = [
		[typeDto([], ['cfg:AnyIBRef']), false, false],
		[typeDto([], ['cfg:CatalogRef']), false, false],
		[typeDto([catalog]), false, false],
		[typeDto([catalog, document]), false, false],
		[typeDto(['xs:string', 'xs:decimal']), false, false],
		[typeDto([catalog, 'xs:string']), true, false],
		[typeDto([catalog, 'v8:UUID']), true, false],
		[typeDto([catalog, 'xs:base64Binary']), false, false],
		[typeDto(['xs:boolean'], ['cfg:CatalogRef']), true, false],
		[typeDto(['xs:string'], ['cfg:CatalogRef', 'cfg:DocumentRef']), true, false],
		[typeDto([], [defined]), false, true],
		[typeDto([catalog, 'xs:string'], [defined]), true, false],
	] as const;
	for (const [index, [type, violation, unverified]] of examples.entries()) {
		test(`Нормативный пример ${index + 1}`, async () => {
			const result = await checked(rule, context(ownerDto([{ name: 'Поле', type }])));
			assert.equal(result.issues.length, Number(violation));
			assert.deepEqual(result.checkedPropertyKeys, unverified ? [] : [propertyKey]);
			assert.deepEqual(result.unverifiedPropertyKeys, unverified ? [propertyKey] : []);
		});
	}

	test('Прерывает проверку после чтения и учитывает неизвестный тип, повторённый в typeSets', async () => {
		const unknown = 'cfg:НераскрытыйТип.Имя';
		const input = context(ownerDto([{ name: 'Поле', type: typeDto([unknown], [unknown]) }]));
		const cancellation = { ...token, isCancellationRequested: false };
		await assert.rejects(checked(rule, {
			...input, ...ruleCancellation(cancellation),
			read: async () => { cancellation.isCancellationRequested = true; return input.read(); },
		}), { code: 'cancelled' });
		assert.deepEqual(await checked(rule, input), { issues: [], checkedPropertyKeys: [], unverifiedPropertyKeys: [propertyKey],
			unchecked: [{ code: 'metadata-declared-type', reason: 'Объявленный тип содержит нераскрытый состав.', propertyKeys: [propertyKey] }] });
	});

	test('Учитывает все семейства R и точные типы N', async () => {
		const families = ['CatalogRef', 'DocumentRef', 'ExchangePlanRef', 'BusinessProcessRef', 'BusinessProcessRoutePointRef',
			'ChartOfCalculationTypesRef', 'TaskRef', 'ChartOfCharacteristicTypesRef', 'ChartOfAccountsRef'];
		for (const reference of ['cfg:AnyIBRef', ...families.flatMap(family => [`cfg:${family}`, `cfg:${family}.Объект`])]) {
			const result = await checked(rule, context(ownerDto([{ name: 'Поле', type: typeDto(['xs:string', reference]) }])));
			assert.equal(result.issues.length, 1, reference);
			assert.ok(result.issues[0].message.includes(reference));
		}
		for (const nonReference of ['xs:string', 'xs:decimal', 'xs:boolean', 'xs:dateTime', 'v8:ValueStorage', 'v8:UUID', 'Null', 'v8:Null', 'cfg:Null']) {
			const result = await checked(rule, context(ownerDto([{ name: 'Поле', type: typeDto([catalog, nonReference]) }])));
			assert.equal(result.issues.length, 1, nonReference);
			assert.ok(result.issues[0].message.includes(`нессылочные (${nonReference})`));
		}
	});

	test('Перечисляет оба класса с исходными именами, игнорирует прочие явные типы', async () => {
		const others = ['cfg:EnumRef.Вид', 'cfg:CatalogManager.Справочник', 'cfg:DocumentObject.Заказ', 'cfg:CatalogRef.',
			'cfg:AnyIBRef.Объект', 'cfg:CatalogReference.Объект', 'other:CatalogRef.Объект', 'cfg:InformationRegisterRecordSet.Регистр',
			'xs:base64Binary', 'v8:Undefined'];
		const valid = await checked(rule, context(ownerDto([
			{ name: 'Поле', type: typeDto([...others, 'xs:string']) },
			{ name: 'Ссылка', type: typeDto([...others, catalog]) },
		])));
		assert.deepEqual(valid.issues, []);
		assert.deepEqual(valid.checkedPropertyKeys, [propertyKey, 'attributes["ссылка"].type']);
		const result = await checked(rule, context(ownerDto([{ name: 'Поле', type: typeDto(
			['CatalogRef.Номенклатура', ...others, 'String', 'xs:string', 'Date'], ['cfg:DocumentRef', catalog],
		) }])));
		assert.equal(result.issues.length, 1);
		assert.match(result.issues[0].message, /ссылочные \(CatalogRef\.Номенклатура, cfg:DocumentRef\) и нессылочные \(String, Date\)/);
	});

	test('Известные исключённые типы в typeSets оставляют однозначный результат', async () => {
		const result = await checked(rule, context(ownerDto([
			{ name: 'Перечисление', type: typeDto(['xs:string'], ['cfg:EnumRef.Status']) },
			{ name: 'ДвоичныеДанные', type: typeDto([catalog], ['xs:base64Binary', 'v8:Undefined']) },
			{ name: 'Объект', type: typeDto(['xs:string'], ['cfg:CatalogObject.Контрагенты', 'cfg:CatalogManager.Контрагенты',
				'cfg:InformationRegisterRecordSet.Цены']) },
			{ name: 'ДругойНабор', type: typeDto(['xs:string'], ['cfg:НеизвестныйТип.Контрагенты']) },
		])));
		assert.deepEqual(result.issues, []);
		assert.deepEqual(result.checkedPropertyKeys, ['перечисление', 'двоичныеданные', 'объект'].map(name => `attributes["${name}"].type`));
		assert.deepEqual(result.unverifiedPropertyKeys, ['attributes["другойнабор"].type']);
	});

	for (const format of ['designer', 'edt'] as const) {
		test(`Обрабатывает составы типов и квалификаторы из DTO ${format}`, async () => {
			const result = await checked(rule, context(await taskDto(format), { objectType: 'Task', format }));
			assert.deepEqual(result.issues.map(({ anchor }) => anchor), [
				'attributes["основание"].type', 'tabularSections["товары"].attributes["ссылка"].type',
			]);
			assert.match(result.issues[1].message, /Задача Поручение, табличная часть Товары, реквизит Ссылка/);
			assert.ok(result.checkedPropertyKeys?.includes('attributes["ссылка"].type'));
			assert.deepEqual(result.unverifiedPropertyKeys, ['addressingAttributes["исполнитель"].type']);
		});
	}

	test('Проверяет все заявленные виды и коллекции, пропускает неоговорённые коллекции', async () => {
		const fields = [{ name: 'Поле', type: typeDto(['xs:string', catalog]) }];
		for (const objectType of ['Catalog', 'Document', 'ExchangePlan', 'ChartOfAccounts', 'ChartOfCharacteristicTypes',
			'ChartOfCalculationTypes', 'BusinessProcess', 'Task', 'InformationRegister', 'AccumulationRegister', 'AccountingRegister',
			'CalculationRegister']) {
			for (const format of ['designer', 'edt'] as const) {
				const register = objectType.endsWith('Register');
				const kind = objectType[0].toLowerCase() + objectType.slice(1);
				const dto = ownerDto(fields, register
					? { kind, dimensions: fields, resources: fields, tabularSections: null }
					: { kind, tabularSections: [{ name: 'Строки', attributes: fields }], dimensions: null, resources: null,
						addressingAttributes: objectType === 'Task' ? fields : null });
				const result = await checked(rule, context(dto, { objectType, format }));
				const expected = register ? [propertyKey, 'dimensions["поле"].type', 'resources["поле"].type']
					: [propertyKey, 'tabularSections["строки"].attributes["поле"].type'];
				if (objectType === 'Task') { expected.push('addressingAttributes["поле"].type'); }
				assert.deepEqual(result.checkedPropertyKeys, expected, `${objectType} ${format}`);
				assert.deepEqual(result.issues.map(issue => issue.anchor), expected, `${objectType} ${format}`);
			}
		}
	});

	test('Экранирует имена и сохраняет адрес при перестановке одноимённых полей разных табличных частей', async () => {
		const type = typeDto([catalog, 'xs:string']);
		const sections = [
			{ name: 'Товары', attributes: [{ name: 'ПОЛЕ"\\', type }] },
			{ name: 'Услуги', attributes: [{ name: 'Поле"\\', type }] },
		];
		const expected = [
			'tabularSections["товары"].attributes["поле\\\"\\\\"].type',
			'tabularSections["услуги"].attributes["поле\\\"\\\\"].type',
		];
		const result = await checked(rule, context(ownerDto([], { tabularSections: sections })));
		assert.deepEqual(result.issues.map(issue => issue.anchor), expected);
		assert.match(result.issues[0].message, /Заказ, табличная часть Товары, реквизит ПОЛЕ/);
		const reversed = await checked(rule, context(ownerDto([], { tabularSections: [...sections].reverse() })));
		assert.deepEqual(reversed.issues.map(issue => issue.anchor), [...expected].reverse());
	});

	test('Публикует два независимых замечания по одному снимку и учитывает фильтры и настройки', async () => {
		const testEnv = await environment();
		const publisher = new CodeStyleProblemsPublisher(testEnv.store);
		const workspace = vscode.workspace as { getConfiguration: typeof vscode.workspace.getConfiguration };
		const previous = workspace.getConfiguration;
		const overrides: Record<string, unknown> = {
			// The repository test host excludes its Tasks documentation directory; the fixture's Tasks are metadata.
			'artifacts.exclude': [],
			'path.out': 'build',
			'codeStyle.enabled': true,
			'codeStyle.categories': { performance: true },
			'codeStyle.projectRules': {},
			'codeStyle.rules': { [rule.id]: { severity: 'error' } },
		};
		workspace.getConfiguration = (section, scope) => {
			const original = previous(section, scope);
			return section === '1c-platform-tools'
				? { ...original, get: (key: string, fallback?: unknown) => overrides[key] ?? original.get(key, fallback) } as vscode.WorkspaceConfiguration
				: original;
		};
		try {
			const src = await fs.readFile(fixturePath('codeStyle', 'stored-field-types', 'task.xml'), 'utf8');
			const file = await testEnv.write('Tasks/Поручение.xml', src);
			const anotherFile = await testEnv.write('Tasks/ДругоеПоручение.xml', src);
			const source = sourceRoots(testEnv.project)[0];
			const target = (ownerFile: string): TargetDescriptor => ({ ...testEnv.target, objectType: 'Task', sourceKind: 'metadata',
				uri: fileUri(ownerFile), targetKey: targetKeyOf(source, 'metadata', ownerFile) });
			let reads = 0;
			let dto: MetadataProperties = await taskDto('designer');
			const provider: SourceProvider = {
				kind: 'metadata', enumerate: async () => assert.fail('Снимок уже определён'),
				read: async (_project, target) => {
					reads++;
					return { kind: 'metadata', uri: target.uri, version: await persistedVersion(target.uri), dto };
				},
			};
			const registry = new RuleRegistry();
			registerRules(registry);
			const settings = new SettingsProvider(registry);
			const engine = callbackEngine();
			const run = async (at: TargetDescriptor) => {
				const current = settings.read(testEnv.root);
				const selected = registry.select(current, { categories: ['performance'] });
				const result = await engine.checkTarget(testEnv.project, at, provider, selected, current.rules,
					token, uri => testEnv.store.fileGeneration(uri));
				return { current, pairs: result.pairs };
			};
			const owner = target(file);
			const { current, pairs } = await run(owner);
			assert.equal(reads, 1, JSON.stringify({ pairs, enabled: current.enabled, categories: current.categories,
				rules: [current.rules[anyRef.id], current.rules[rule.id]] }));
			assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.status]), [[anyRef.id, 'completed'], [rule.id, 'completed']]);
			const collision = pairs.flatMap(pair => pair.issues).filter(issue => issue.anchor === 'attributes["основание"].type');
			assert.equal(collision.length, 2);
			assert.notEqual(collision[0].id, collision[1].id);
			assert.deepEqual(collision.map(issue => issue.severity), ['warning', 'error']);
			testEnv.store.setRuleRevisions(testEnv.project.key, Object.fromEntries(
				Object.entries(current.rules).map(([id, settings]) => [id, settings.revision]),
			));
			for (const [index, pair] of pairs.entries()) {
				assert.ok(await testEnv.store.commit(issuedTicket(testEnv.store, {
					runId: `formats-${index}`, sequence: index + 1, project: testEnv.project, projectKey: testEnv.project.key,
					ruleId: pair.ruleId, ruleDefinitionRevision: index + 1, area: 'metadata', category: 'performance', severity: current.rules[pair.ruleId].severity,
					target: owner, settingsRevision: current.rules[pair.ruleId].revision, sourceVersion: pair.sourceVersion,
					dependencies: pair.dependencies, cancellation: token,
				}), pair.issues, pair.checkedPropertyKeys, pair.unverifiedPropertyKeys));
			}
			assert.equal(vscode.languages.getDiagnostics(vscode.Uri.file(file)).filter(problem =>
				problem.source === '1C Code Style' && problem.message.includes('Основание') && problem.range.start.line === 0).length, 2);
			assert.equal(testEnv.store.getIssues({ ruleId: rule.id, severity: 'error', category: 'performance' }).length, 2);
			assert.equal(await fs.readFile(file, 'utf8'), src);

			const other = await run(target(anotherFile));
			assert.notEqual(other.pairs[0].issues[0].id, pairs[0].issues[0].id);
			overrides['codeStyle.rules'] = { [anyRef.id]: { enabled: false } };
			const remaining = await run(owner);
			assert.deepEqual(remaining.pairs.map(pair => pair.ruleId), [rule.id]);
			assert.equal(remaining.pairs[0].issues.length, 2);
			assert.equal(remaining.pairs[0].issues[0].severity, 'warning');
			assert.equal(remaining.current.rules['common-module-type'].severity, 'error');

			dto = ownerDto([], { kind: 'task', addressingAttributes: null });
			assert.equal((await run(owner)).pairs[0].error?.code, 'metadataPropertiesInvalid');
			overrides['codeStyle.categories'] = { performance: false };
			assert.deepEqual((await run(owner)).pairs, []);
			assert.equal(reads, 4);
		} finally {
			workspace.getConfiguration = previous;
			publisher.dispose();
			await testEnv.cleanup();
		}
	});
});
