import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { freezeSnapshot, SourceDataError } from '../../features/codeStyle/core/sourceVersion';
import { dbObjectAnyRefTypeRule as rule } from '../../features/codeStyle/rules/metadata/db-object-anyref-type.check';
import { registerRules } from '../../features/codeStyle/rules/registerRules';
import { ruleCancellation } from './ruleCancellation';
import { checked, context, ownerDto, taskDto, typeDto } from './storedFieldTypesHelpers';

const broadTypes = [
	'cfg:AnyIBRef', 'cfg:CatalogRef', 'cfg:DocumentRef', 'cfg:ExchangePlanRef', 'cfg:BusinessProcessRef',
	'cfg:BusinessProcessRoutePointRef', 'cfg:ChartOfCalculationTypesRef', 'cfg:TaskRef',
	'cfg:ChartOfCharacteristicTypesRef', 'cfg:ChartOfAccountsRef',
];

suite('Code Style: db-object-anyref-type', () => {
	test('Регистрирует правило metadata/performance без опций и исправления', () => {
		const registry = new RuleRegistry();
		registerRules(registry);
		assert.equal(registry.get('db-object-anyref-type'), rule);
		assert.equal(rule.title, 'Обобщённый ссылочный тип реквизита');
		assert.equal(rule.area, 'metadata');
		assert.equal(rule.category, 'performance');
		assert.equal(rule.defaultSeverity, 'warning');
		assert.equal(rule.defaultEnabled, true);
		assert.deepEqual(rule.sourceKinds, ['metadata']);
		assert.deepEqual(rule.requires, ['read', 'checkCancellation']);
		assert.equal(rule.options, undefined);
		assert.equal(rule.fix, undefined);
	});

	for (const broad of broadTypes) {
		test(`Находит ${broad} отдельно в typeSets и не находит конкретную ссылку`, async () => {
			const input = context(ownerDto([{ name: 'Основание', type: typeDto([], [broad]) }]));
			const result = await checked(rule, input);
			const [issue] = result.issues;
			const propertyKey = 'attributes["основание"].type';
			assert.equal(result.issues.length, 1);
			assert.deepEqual(result.checkedPropertyKeys, [propertyKey]);
			assert.equal(issue.anchor, propertyKey);
			assert.equal(issue.location.uri, input.target.uri);
			assert.ok(issue.message.includes(`Документ Заказ, реквизит Основание`) && issue.message.includes(broad));
			assert.deepEqual(issue.propertyFindings, [{ propertyKey, message: issue.message }]);
			assert.equal(issue.profileId, undefined);
			assert.equal(issue.propertyDifferences, undefined);
			if (broad === 'cfg:AnyIBRef') { return; }
			const concrete = await checked(rule, context(ownerDto([{ name: 'Основание', type: typeDto([`${broad}.Объект`, 'xs:string']) }])));
			assert.deepEqual(concrete.issues, []);
			assert.deepEqual(concrete.checkedPropertyKeys, [propertyKey]);
		});
	}

	test('Сообщает об одном нарушении, сохраняя порядок первых записей и объединяя эквиваленты', async () => {
		const input = context(freezeSnapshot(ownerDto([{ name: 'Поле', type: typeDto(
			['xs:string', 'AnyRef', 'cfg:CatalogRef'], ['cfg:AnyIBRef', 'CatalogRef', 'cfg:DocumentRef'],
		) }])));
		const result = await checked(rule, input);
		assert.equal(result.issues.length, 1);
		assert.ok(result.issues[0].message.includes('(AnyRef, cfg:CatalogRef, cfg:DocumentRef)'));
	});

	for (const format of ['designer', 'edt'] as const) {
		test(`Находит наборы ссылок из DTO ${format}, пропускает непрозрачный тип адресации`, async () => {
			const result = await checked(rule, context(freezeSnapshot(await taskDto(format)), { objectType: 'Tasks', format }));
			assert.deepEqual(result.issues.map(({ anchor }) => anchor), ['attributes["ссылка"].type', 'attributes["основание"].type']);
			assert.deepEqual(result.checkedPropertyKeys, [
				'attributes["ссылка"].type', 'attributes["основание"].type', 'tabularSections["товары"].attributes["ссылка"].type',
			]);
			assert.deepEqual(result.unverifiedPropertyKeys, ['addressingAttributes["исполнитель"].type']);
		});
	}

	test('Не отмечает как проверенное поле с неизвестным составом без доказанного нарушения', async () => {
		const result = await checked(rule, context(ownerDto([
			{ name: 'Определяемый', type: typeDto([], ['cfg:DefinedType.Сотрудник']) },
			{ name: 'Характеристика', type: typeDto(['cfg:Characteristic.Артикул', 'xs:string']) },
			{ name: 'Идентификатор', type: typeDto([], [], ['opaque-id']) },
			{ name: 'Набор', type: typeDto([], ['cfg:НеизвестныйНабор']) },
			{ name: 'Нарушение', type: typeDto(['xs:string'], ['cfg:DefinedType.Сотрудник', 'cfg:DocumentRef']) },
		])));
		assert.deepEqual(result.checkedPropertyKeys, ['attributes["нарушение"].type']);
		assert.deepEqual(result.issues.map(({ anchor }) => anchor), result.checkedPropertyKeys);
		assert.deepEqual(result.unverifiedPropertyKeys, ['определяемый', 'характеристика', 'идентификатор', 'набор'].map(name => `attributes["${name}"].type`));
	});

	test('Пропускает исключённые цели и заимствованные узлы вместе с их полями', async () => {
		for (const target of [
			{ sourceKind: 'bsl' }, { isSourceRoot: true }, { objectBelonging: 'Adopted' },
			...['Enum', 'Form', 'CommonAttribute', 'Constant', 'DefinedType', 'SessionParameter', 'Report', 'DataProcessor',
				'ExternalReport', 'ExternalDataProcessor', 'ExternalDataSource', 'CommonModule'].map(objectType => ({ objectType })),
		] as const) {
			const input = context(ownerDto(), target);
			assert.equal(rule.supportsTarget?.(input.target), false);
			assert.deepEqual(await rule.check({ ...input, read: async () => assert.fail('Пропущенная цель прочитана') }), { status: 'skipped' });
		}
		assert.deepEqual(await rule.check(context(ownerDto([], { objectBelonging: 'ADOPTED' }))), { status: 'skipped' });
		const checkedOwn = await checked(rule, context(ownerDto([
			{ objectBelonging: 'ADOPTED' }, { name: 'Свой', type: typeDto([], ['cfg:AnyIBRef']) },
		], { objectBelonging: 'OWN', standardAttributes: [null], forms: [null], commands: [null], tabularSections: [
			{ objectBelonging: 'Adopted', attributes: [null] },
			{ name: 'Товары', attributes: [{ objectBelonging: 'Adopted' }] },
		] })));
		assert.deepEqual(checkedOwn.issues.map(({ anchor }) => anchor), ['attributes["свой"].type']);
		assert.deepEqual(checkedOwn.checkedPropertyKeys, ['attributes["свой"].type']);
		const empty = await checked(rule, context(ownerDto()));
		assert.deepEqual(empty, { issues: [], checkedPropertyKeys: [], unverifiedPropertyKeys: [] });
	});

	test('Передаёт ошибки поставщика, отклоняет испорченный DTO и неизвестную схему', async () => {
		for (const dto of [
			ownerDto([], { kind: 'catalog' }), ownerDto([], { internalName: '' }),
			ownerDto([], { attributes: undefined }), ownerDto([], { tabularSections: [null] }),
			ownerDto([{ type: typeDto(['xs:boolean']) }]), ownerDto([{ name: 'Поле' }]),
			ownerDto([{ name: 'Поле', type: { types: [] } }]),
			ownerDto([{ name: 'Поле', type: { types: ['xs:boolean'], typeSets: [], typeIds: 'opaque-id' } }]),
			ownerDto([{ name: 'Поле', type: typeDto() }]),
			ownerDto([{ name: 'Поле', type: typeDto([' ']) }]),
			ownerDto([{ name: 'Поле', type: typeDto(['xs:boolean']) }, { name: 'поле', type: typeDto(['xs:string']) }]),
		]) {
			await assert.rejects(checked(rule, context(dto)), { code: 'metadataPropertiesInvalid' });
		}
		await assert.rejects(checked(rule, context(ownerDto([], { tabularSections: [{ name: 'A' }] }), { format: 'edt' })),
			{ code: 'metadataPropertiesInvalid' });
		await assert.rejects(checked(rule, context(ownerDto(), { metadata: {
			configurationFile: '/Configuration.xml', objectFile: '/Documents/Order.xml', schemaSupported: false,
		} })), { code: 'unsupportedSource' });
		const readFailure = new SourceDataError('sourceReadFailed', 'Чтение завершилось ошибкой');
		await assert.rejects(checked(rule, { ...context(ownerDto()), read: async () => { throw readFailure; } }), readFailure);
	});

	test('Повреждённый признак принадлежности владельца и дочерних узлов даёт техническую ошибку', async () => {
		const field = { name: 'Поле', type: typeDto(['xs:string']) };
		const invalidBelonging = { value: 'ADOPTED' };
		const tests = [
			context(ownerDto([field]), { objectBelonging: invalidBelonging as unknown as string }),
			context(ownerDto([field], { objectBelonging: invalidBelonging })),
			context(ownerDto([{ ...field, objectBelonging: 0 }])),
			context(ownerDto([], { tabularSections: [{ name: 'Строки', attributes: [field], objectBelonging: null }] })),
			context(ownerDto([], { tabularSections: [{ name: 'Строки', attributes: [{ ...field, objectBelonging: [] }] }] })),
		];
		for (const input of tests) {
			await assert.rejects(checked(rule, input), { code: 'metadataPropertiesInvalid', message: /objectBelonging/ });
		}
	});

	test('Прерывает чтение DTO при отмене внутри коллекции', async () => {
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const input = context(ownerDto([
				{ get name() { cancellation.cancel(); return 'Первое'; }, type: typeDto(['xs:boolean']) },
				{ get name() { return assert.fail('Следующее поле не читается'); } },
			]));
			await assert.rejects(checked(rule, { ...input, ...ruleCancellation(cancellation.token) }), { code: 'cancelled' });
		} finally { cancellation.dispose(); }
	});
});
