import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { analyzeFormParts } from '../../features/codeStyle/analysis/forms/analyzeForm';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { formModuleFacts } from '../../features/codeStyle/analysis/forms/moduleFacts';
import { normalizeFormSelection } from '../../features/codeStyle/analysis/forms/selection';
import {
	memberResolution,
	resolveValueType,
	valueType,
} from '../../features/codeStyle/analysis/metadata/resolveTypes';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { FormSelection } from '../../features/codeStyle/contracts/form';
import { formCommandHandlerBindingRule } from '../../features/codeStyle/rules/forms/form-command-handler-binding.check';
import { formDataPathMissingMemberRule } from '../../features/codeStyle/rules/forms/form-data-path-missing-member.check';

const id = { uri: 'file:///cf/Form.xml', sourceKey: 'cf', targetKey: 'F', version: 'v1', format: 'designer' };
const check = () => {};
const targetModule = (text: string) =>
	analyzeBsl({ uri: 'file:///cf/Module.bsl', version: 'v1', text }, { isCancellationRequested: false });
const model = (fields: Record<string, unknown>, own = true) =>
	createFormModel({ items: [], commands: [], attributes: [], parameters: [], events: [], ...fields }, own);
const noMeta = new Proxy(
	{},
	{
		get() {
			throw new Error('Лишний запрос к метаданным');
		},
	},
) as MetadataApi;
function consumer(form: ReturnType<typeof model>, code?: string, metadata: MetadataApi = noMeta) {
	let modules = 0;
	return {
		get modules() {
			return modules;
		},
		async analyzeForm(request?: FormSelection) {
			const selected = normalizeFormSelection(request);
			const parts = selectFormParts(form, selected, check);
			return analyzeFormParts(parts, id, {
				check,
				metadata,
				moduleFacts: async () => {
					modules++;
					return formModuleFacts(code === undefined ? undefined : targetModule(code));
				},
			});
		},
	};
}
const item = (name: string, command: string) => ({
	name,
	type: 'Button',
	properties: { CommandName: command },
});
const path = (name: string, dataPath: string) => ({ name, type: 'InputField', dataPath });
async function checkRule(rule: typeof formCommandHandlerBindingRule, ctx: ReturnType<typeof consumer>) {
	const r = await rule.check({ ...ctx, checkCancellation: check } as unknown as RuleContext);
	if (!('issues' in r)) {
		throw new Error('Expected property coverage');
	}
	return r;
}
suite('Task 97: общие факты форм и два встроенных правила', () => {
	test('Одна потерянная процедура команды, не по ошибке на каждую из двух кнопок; два разных события', async () => {
		const form = model({
			items: [
				{
					name: 'Group',
					type: 'UsualGroup',
					items: [
						item('A', 'Form.Command.Принять'),
						item('B', 'fORM.CoMMand.принять'),
						item('Печать', 'Form.Command.Печать'),
						item('Auto', 'Form.StandardCommand.Close'),
						{
							name: 'E',
							attached: true,
							events: [
								{ name: 'Click', handler: 'Обработать' },
								{ name: 'Change', handler: 'ТолькоСтрока' },
							],
						},
					],
				},
			],
			commands: [{ name: 'Принять', action: 'СтароеИмя' }, { name: 'БезДействия' }],
			events: [{ name: 'BeforeOpen', handler: 'A0EB2081-DCEE-49A9-9884-8CBB264C672D' }],
		});
		const ctx = consumer(
			form,
			'Процедура ОБРАБОТАТЬ()\n// Процедура СтароеИмя()\nХ = "ТолькоСтрока";\nКонецПроцедуры',
		);
		const result = await checkRule(formCommandHandlerBindingRule, ctx);
		assert.equal(ctx.modules, 1);
		assert.equal(result.issues.length, 3);
		assert.equal(result.issues.filter((f) => f.message.includes('СтароеИмя')).length, 1);
		assert.equal(new Set(result.issues.map((f) => f.anchor)).size, 3);
		assert.ok(result.issues.every((f) => f.location.uri === id.uri));
	});
	test('Программная команда и внешнее изменение дают unknown только относящимся к ним привязкам', async () => {
		const form = model({
			items: [item('A', 'Form.Command.Печать'), item('B', 'Form.Command.Архив')],
			commands: [{ name: 'D', action: 'Отсутствует' }],
		});
		const run = async (code: string) => {
			const r = await consumer(form, code).analyzeForm({ select: [{ section: 'bindings' }] });
			const p = r.parts[0];
			assert.ok(p.section === 'bindings');
			return p.records.map((f) => f.status);
		};
		assert.deepEqual(await run('Команды.Добавить("Печать");'), ['unknown', 'missing', 'missing']);
		assert.deepEqual(await run('Сервис.Настроить(Команды);'), ['unknown', 'unknown', 'unknown']);
		assert.deepEqual(await run('Сервис.Настроить(ЭтаФорма.Команды);'), ['unknown', 'unknown', 'unknown']);
		assert.deepEqual(await run('Сервис.Настроить(ЭтаФорма);'), ['unknown', 'unknown', 'unknown']);
		assert.deepEqual(await run('Function Отсутствует()\nEndFunction'), ['missing', 'missing', 'missing']);
		assert.deepEqual(await run('Процедура Обрыв('), ['unknown', 'unknown', 'unknown']);
	});
	test('Передача коллекции команд не делает события элемента и самой формы неизвестными', async () => {
		const form = model({
			items: [{ name: 'D', type: 'InputField', events: [{ name: 'OnChange', handler: 'НетСобытия' }] }],
			commands: [{ name: 'D', action: 'Отсутствует' }],
			events: [{ name: 'BeforeOpen', handler: 'НетСобытияФормы' }],
		});
		const run = async (code: string) => {
			const r = await consumer(form, code).analyzeForm({ select: [{ section: 'bindings' }] });
			const part = r.parts[0];
			assert.ok(part.section === 'bindings');
			return Object.fromEntries(part.records.map((fact) => [fact.ownerKind, fact.status]));
		};
		assert.deepEqual(await run('Сервис.Настроить(ЭтаФорма.Команды);'), { command: 'unknown', item: 'missing', form: 'missing' });
		assert.deepEqual(await run('Команды.D.Действие = "НовоеИмя";'), { command: 'unknown', item: 'missing', form: 'missing' });
		assert.deepEqual(await run('Сервис.Настроить(Элементы);'), { command: 'missing', item: 'unknown', form: 'missing' });
	});
	test('Стандартные команды элемента не превращаются в неизвестные локальные привязки', async () => {
		const form = model({ items: [
			item('Штатная', 'Form.Item.КомпоновщикНастроекНастройкиОтбор.StandardCommand.AddFilterItem'),
			item('Неизвестная', 'Form.Item.Нестандартное.НеподдерживаемоеИмя'),
		] });
		const r = await consumer(form).analyzeForm({ select: [{ section: 'bindings' }] });
		const part = r.parts[0];
		assert.ok(part.section === 'bindings');
		assert.deepEqual(part.records.map((fact) => fact.status), ['ignored', 'unknown']);
	});
	test('GUID в имени события не доказывает, что обработчик должен быть в модуле', async () => {
		const ctx = consumer(model({
			events: [{ name: 'A0EB2081-DCEE-49A9-9884-8CBB264C672D', handler: 'НеизвестнаяПроцедура' }],
		}));
		const result = await checkRule(formCommandHandlerBindingRule, ctx);
		assert.equal(result.issues.length, 0);
		assert.equal(ctx.modules, 0);
	});
	test('Непредставимое имя связи не считается пустым корректным значением', async () => {
		const ctx = consumer(
			model({
				items: [{ name: 'K', type: 'Button', structuredProperties: { CommandName: { value: 'X' } } }],
			}),
		);
		const result = await checkRule(formCommandHandlerBindingRule, ctx);
		assert.equal(result.issues.length, 0);
		assert.equal(result.unverifiedPropertyKeys?.length, 1);
		assert.equal(ctx.modules, 0);
	});
	test('Ленивая загрузка модуля, заимствование и настоящая отрицательная зависимость', async () => {
		const c = consumer(model({ commands: [{ name: 'P' }], items: [item('K', 'Form.Command.P')] }));
		await checkRule(formCommandHandlerBindingRule, c);
		assert.equal(c.modules, 0);
		for (const own of [true, false]) {
			const ctx = consumer(model({ commands: [{ name: 'C', action: 'Подготовить' }] }, own));
			const r = await checkRule(formCommandHandlerBindingRule, ctx);
			assert.equal(ctx.modules, 1);
			assert.equal(r.issues.length, own ? 1 : 0);
			if (!own) {
				assert.equal(r.unverifiedPropertyKeys?.length, 1);
			}
		}
	});
	test('Пути: корень, программные реквизиты, служебный путь, DynamicList и частичные колонки', async () => {
		const form = model({
			items: [
				path('A', 'ОбъекТ'),
				path('B', 'Нет.Колонка'),
				path('C', 'Элементы.X.ТекущиеДанные.Y'),
				path('D', '~Устарело'),
				path('E', 'Список.Цена'),
				path('F', 'Таблица.Цена'),
				path('G', 'Таблица.Нет'),
				path('H', ''),
			],
			attributes: [
				{ name: 'Объект' },
				{ name: 'Список', type: { types: ['cfg:DynamicList'] } },
				{ name: 'Таблица', type: { types: ['v8:ValueTable'] }, columns: [{ name: 'Цена' }] },
			],
		});
		for (const code of [undefined, 'ИзменитьРеквизиты(Массив);', 'Элементы.B.ПутьКДанным = "Список";']) {
			const ctx = consumer(form, code),
				result = await ctx.analyzeForm({ select: [{ section: 'dataPaths' }] });
			const part = result.parts[0];
			assert.ok(part.section === 'dataPaths');
			assert.deepEqual(
				part.records.map((f) => f.state),
				[
					'present',
					code ? 'unknown' : 'missing',
					'unknown',
					'ignored',
					'unknown',
					'present',
					'unknown',
					'ignored',
				],
			);
			assert.equal(ctx.modules, 1);
			assert.equal((await checkRule(formDataPathMissingMemberRule, ctx)).issues.length, code ? 0 : 1);
		}
	});
	test('RecordManager resolves through the same owner/member API, not a separate form parser', async () => {
		const object = {
			kind: 'InformationRegister',
			name: 'Цены',
			fullName: 'InformationRegister.Цены',
			sourceKey: 'cf',
			targetKey: 'reg',
			uri: 'file:///r',
			displayName: 'РегистрСведений.Цены',
		};
		const lookup = {
			identity: async (kind: string, name: string) =>
				kind === object.kind && name === object.name ? object : undefined,
		};
		const resolved = await resolveValueType({ types: ['cfg:InformationRegisterRecordManager.Цены'] }, lookup);
		assert.equal(resolved.complete, true);
		assert.equal(resolved.alternatives[0]?.kind, 'object');
		assert.equal(resolved.alternatives[0]?.name, 'cfg:InformationRegisterRecordManager.Цены');
		assert.equal(resolved.alternatives[0]?.object?.targetKey, 'reg');
	});
	test('Табличная часть → тип строки, не тип коллекции; отсутствующий член и нераскрытый конечный тип', async () => {
		const val = (name: string, kind: 'object' | 'row' | 'table') =>
			valueType(undefined, [{ key: name, name, kind }]);
		const obj = val('Document.P', 'object'),
			collection = val('Lines', 'table'),
			row = val('Line', 'row');
		const unknown = valueType(undefined, [], [{ key: 'unknown', reason: 'Тип не раскрыт.' }]);
		const visits: string[] = [],
			batches: string[][] = [];
		const metadata = {
			resolveType: async () => ({ status: 'ready', complete: true, type: obj }),
			resolveMember: async (type: typeof obj, name: string) => {
				const id = type.alternatives[0];
				visits.push(id.key + '.' + name);
				const found =
					(id.key === 'Document.P' && name === 'Товары') || (id.key === 'Line' && name === 'Цена');
				const member = found
					? {
							kind: id.key === 'Document.P' ? ('table' as const) : ('tableField' as const),
							name,
							aliases: [],
							origin: 'fixture',
							type: id.key === 'Document.P' ? collection : unknown,
							...(id.key === 'Document.P' && { rowType: row }),
						}
					: undefined;
				return {
					status: 'ready',
					complete: !!member?.type.complete,
					member: memberResolution(name, type, [
						{ alternative: id, state: found ? 'present' : 'absent', member },
					]),
				};
			},
		} as unknown as MetadataApi;
		metadata.resolveMembers = (items) => {
			batches.push(items.map((i) => i.name));
			return items.map((i) => metadata.resolveMember(i.type, i.name));
		};
		const f = model({
			items: [
				path('X', 'Объект.Товары.Цена'),
				path('Y', 'Объект.Товары.Нет'),
				path('Skip', 'Другой.Атрибут'),
			],
			attributes: [
				{ name: 'Объект', type: { types: ['cfg:DocumentObject.P'] } },
				{ name: 'Другой', type: { types: ['cfg:CatalogRef.Z'] } },
			],
		});
		const result = await consumer(f, undefined, metadata).analyzeForm({
			select: [{ section: 'dataPaths', filter: { names: ['X', 'Y'] } }],
		});
		const part = result.parts[0];
		assert.ok(part.section === 'dataPaths');
		assert.deepEqual(
			part.records.map((f) => [f.state, f.missingSegment]),
			[
				['present', undefined],
				['missing', 'Нет'],
			],
		);
		assert.deepEqual(visits, ['Document.P.Товары', 'Line.Цена', 'Line.Нет']);
		assert.deepEqual(batches, [['Товары'], ['Цена', 'Нет']]);
	});
});
