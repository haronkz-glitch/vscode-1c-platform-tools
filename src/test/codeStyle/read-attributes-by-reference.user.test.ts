import { fixturePath } from '../fixtures/helpers/fixturePath';
import { callbackEngine, localMemberAnalysis, localMemberRule } from './callbackEngine';
import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createModuleInfo } from '../../features/codeStyle/analysis/bsl/moduleInfo';
import { memberAccessIndex } from '../../features/codeStyle/analysis/bsl/memberAccesses';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { matchMember, objectType, resolveValueType, unknownType, valueType } from '../../features/codeStyle/analysis/metadata/resolveTypes';
import type { MetadataMember, MetadataTypeDescription } from '../../features/codeStyle/analysis/metadata/valueTypes';
import { createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import type { MetadataObjectIdentity, MetadataObjectRef } from '../../features/codeStyle/contracts/targets';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { UncheckedReason } from '../../features/codeStyle/contracts/diagnostics';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { exportedRule, fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { sameProjectRoot } from '../../shared/workspaceProjects';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, issuedTicket, unusedContextMethods, effective, environment, token, within, type Environment } from './helpers';
import { scalarFixture } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

const root = path.resolve(__dirname, '../../..');
const scriptPath = path.join(root, 'user-rules', 'read-attributes-by-reference.js');
const script = createRequire(__filename)(scriptPath) as RuleDefinition;
const reference = {
	title: 'Чтение отдельных реквизитов объекта из базы данных',
	url: 'https://its.1c.ru/db/content/v8std/src/300/300/i8100496.htm',
};
type Attribute = { readonly name: string; readonly types: readonly string[]; readonly aliases?: readonly string[];
	readonly typeIds?: readonly string[] };
type ObjectMetadata = { readonly kind: string; readonly name: string; readonly attributes: readonly Attribute[];
	readonly tabularSections: readonly { readonly name: string; readonly attributes: readonly Attribute[] }[] };
type Kind = ObjectMetadata['kind'];
const attribute = (name: string, types = ['xs:string'], aliases?: string[]) => ({ name, types, aliases });
const catalog = {
	kind: 'Catalog', name: 'Контрагенты', attributes: [
		attribute('ИНН'), attribute('Код', undefined, ['Code']), attribute('Родитель', ['cfg:CatalogRef.Контрагенты']),
	],
	tabularSections: [],
} satisfies ObjectMetadata;
const types = [
	['Document', 'Дата'], ['Catalog', 'Код'], ['ExchangePlan', 'Код'], ['ChartOfCharacteristicTypes', 'Код'],
	['ChartOfAccounts', 'Код'], ['ChartOfCalculationTypes', 'Код'], ['BusinessProcess', 'Дата'], ['Task', 'Дата'],
] as const satisfies readonly (readonly [Kind, string])[];

type Expected = readonly [line: number, receiver: string, selection: string, attribute?: string, access?: 'read' | 'write'];

suite('Code Style: пользовательское правило read-attributes-by-reference', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	function contextFor(lines: readonly string[], objects: readonly ObjectMetadata[] = [], owner?: ObjectMetadata): RuleContext {
		const target = e.target;
		const snapshot = { kind: 'bsl', uri: target.uri, text: lines.join('\n'), version: '1' } as const;
		const fixtures = [...new Set(owner ? [...objects, owner] : objects)].map(data => {
			const fullName = `${data.kind}.${data.name}`;
			const object: MetadataObjectIdentity = { sourceKey: target.sourceKey, targetKey: fullName, kind: data.kind,
				name: data.name, fullName, displayName: fullName, uri: target.uri };
			return { object, data };
		});
		const fixtureFor = (ref: MetadataObjectRef) => fixtures.find(({ object }) => typeof ref === 'string'
			? object.fullName.toLowerCase() === ref.toLowerCase() : object.targetKey === ref.targetKey && object.sourceKey === ref.sourceKey);
		const resolve = (input: MetadataTypeDescription) => resolveValueType(input, {
			identity: async (kind, name) => fixtureFor(`${kind}.${name}`)?.object,
		});
		const ownerObject = owner && fixtureFor(`${owner.kind}.${owner.name}`)?.object;
		const skipped = { status: 'skipped', reason: 'В фикстуре нет объекта' } as const;
		const membersOf = async (ref: MetadataObjectRef, section?: string): Promise<readonly MetadataMember[] | undefined> => {
			const fixture = fixtureFor(ref);
			if (!fixture) { return undefined; }
			const { object, data } = fixture;
			const attributes = section === undefined ? data.attributes : data.tabularSections.find(table => table.name === section)?.attributes;
			if (!attributes) { return undefined; }
			const fields = await Promise.all(attributes.map(async (field): Promise<MetadataMember> => ({
				name: field.name, aliases: field.aliases ?? [], kind: section ? 'tableField' : 'attribute', owner: object,
				origin: 'fixture', type: await resolve(field),
			})));
			return section === undefined ? [...fields, ...data.tabularSections.map((table): MetadataMember => ({
				name: table.name, aliases: [], kind: 'table', owner: object, origin: 'fixture',
				type: valueType(undefined, [objectType('table', object, table.name)]),
				rowType: valueType(undefined, [objectType('row', object, table.name)]),
			}))] : fields;
		};
		const cancellation = ruleCancellation(token);
		const metadata = new TargetMetadata(target, scalarFixture(async (_ruleId, request) => {
			switch (request.kind) {
				case 'readMetadataOwner': return ownerObject ? { status: 'ready', complete: true, object: ownerObject } : skipped;
				case 'readMetadataMembers': {
					const members = await membersOf(request.object, request.section);
					if (!members) { return skipped; }
					assert.equal(request.selection?.select, 'types');
					const names = request.selection.names;
					const fields = names.map(name => {
						const member = matchMember(members, name);
						return { name, alternatives: [{ state: member ? 'present' as const : 'absent' as const, ...(member && { member }) }],
							complete: member?.type.complete ?? true };
					});
					return { status: 'ready', select: 'types', complete: fields.every(field => field.complete), fields };
				}
				case 'resolveMetadataType': {
					const input = request.description;
					let type;
					if ('representation' in input) {
						const ref = input.object;
						const address = typeof ref !== 'string' && 'kind' in ref ? ref.kind + '.' + ref.name : ref;
						const fixture = fixtureFor(address);
						type = valueType(undefined, fixture ? [objectType(input.representation, fixture.object)] : [], fixture ? [] : [unknownType]);
					} else { type = await resolve(input); }
					return { status: 'ready', complete: type.complete, type, incomplete: type.incomplete[0] };
				}
				default: return assert.fail('Неожиданный запрос метаданных ' + request.kind);
			}
		})).forRule(script.id, new Set(), new Set(), cancellation.checkCancellation, promise => promise);
		return {
			...unusedContextMethods,
			bsl: { ...unusedContextMethods.bsl, moduleInfo: () => ({ kind: 'other' }) },
			project: e.project, target, sourceVersion: snapshot.version, ...cancellation,
			settings: { ...effective, category: 'performance', severity: 'error' },
			read: async () => snapshot,
			readConfiguration: async () => assert.fail('Тест предоставляет сведения через metadata'),
			metadata,
		};
	}

	async function assertAccesses(lines: readonly string[], expected: readonly Expected[], context: RuleContext,
		incomplete: readonly UncheckedReason[] = []) {
		const result = await localMemberAnalysis(context)();
		assert.equal(result.status, 'ready');
		assert.deepEqual([result.uri, result.sourceVersion], [context.target.uri, context.sourceVersion]);
		assert.deepEqual(result.incomplete, incomplete);
		const output = await script.check({ ...context, bsl: { ...context.bsl, memberAccesses: async selection => {
			assert.deepEqual(selection, { filter: { access: ['read'] } });
			return result;
		} } });
		const issues = 'issues' in output ? output.issues : output;
		assert.ok(Array.isArray(issues));
		const rows = result.records.filter(row => row.access === 'write' || issues.some(issue => issue.location.range === row.range));
		assert.deepEqual(issues.map(issue => issue.location.range), rows.filter(r => r.access === 'read').map(r => r.range));
		assert.deepEqual(rows.map(({ access, receiverText, name, range }) => ({ access, receiverText, name, range })), expected.map(([line, receiverText, selection, name = selection, access = 'read']) => {
			const character = lines[line].lastIndexOf(selection);
			assert.ok(character >= 0, selection);
			return { access, receiverText, name, range: {
				start: { line, character }, end: { line, character: character + selection.length },
			} };
		}));
		return { ...result, output };
	}

	test('Объявляет пользовательское правило BSL, ошибку производительности и стандарт №496', () => {
		const { rule, execution } = exportedRule(script);
		assert.deepEqual([rule.apiVersion, rule.version, rule.minPlatformToolsVersion], [3, '1.3.1', '0.9.40-rev19']);
		assert.deepEqual(rule.requires, ['bsl.memberAccesses', 'checkCancellation']);
		assert.equal(rule.defaultEnabled, true);
		assert.deepEqual([rule.id, rule.area, rule.category, rule.sourceKinds, rule.defaultSeverity, execution],
			['read-attributes-by-reference', 'bsl', 'performance', ['bsl'], 'error', 'worker']);
		assert.equal(rule.fix, undefined);
		assert.match(rule.description, /ОбщегоНазначения\.ЗначенияРеквизитовОбъекта/u);
		assert.deepEqual(rule.references?.map(({ title, url }) => [title.match(/\b496\b/u)?.[0], title.includes(reference.title), url]),
			[['496', true, reference.url]]);
	});

	test('#78: неизвестный вызов в попытке сбрасывает глобальную, запись после блока не влияет на исключение', async () => {
		const lines = ['Перем Глобальная;', 'Глобальная = Справочники.Контрагенты.НайтиПоКоду("1");',
			'Ссылка = Глобальная;', 'Попытка', '    А = Ссылка.ИНН;', '    Вызов();', 'Исключение',
			'    Б = Глобальная.Код;', '    В = Ссылка.Код;', 'КонецПопытки;', 'Ссылка = Неопределено;'];
		const context = contextFor(lines, [catalog]);
		const requests: unknown[] = [];
		const metadata = { ...context.metadata,
			owner: () => { requests.push('owner'); return context.metadata.owner(); },
			resolveType: type => {
				requests.push(type);
				return context.metadata.resolveType(type);
			},
			resolveMember: (type, name) => { requests.push(name); return context.metadata.resolveMember(type, name); },
		} satisfies RuleContext['metadata'];
		const facts = await assertAccesses(lines, [[4, 'Ссылка', 'ИНН'], [8, 'Ссылка', 'Код']], { ...context, metadata });
		const result = facts.output;
		const ref = { object: { kind: 'Catalog', name: 'Контрагенты' }, representation: 'reference' };
		assert.deepEqual(requests, ['owner', ref, 'инн', ref, 'код']);
		assert.deepEqual(result, [[4, 'ИНН'], [8, 'Код']].map(([line, name]) => ({
			message: `Чтение реквизита "${name}" по ссылке. В серверном коде используйте ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Ссылка, "${name}").`,
			location: { uri: context.target.uri, range: { start: { line, character: 15 }, end: { line, character: 18 } } },
		})));
	});

	test('В известных необъектных модулях проверяет ссылки без запроса владельца', async () => {
		const lines = ['Ссылка = Справочники.Контрагенты.НайтиПоКоду("1");', 'Значение = Ссылка.ИНН;'];
		const context = contextFor(lines, [catalog]);
		for (const [format, relative] of [
			['designer', 'CommonModules/Test/Ext/Module.bsl'], ['edt', 'CommonModules/Test/Module.bsl'],
			['designer', 'Documents/Sale/Forms/Edit/Ext/Form/Module.bsl'], ['edt', 'Documents/Sale/Forms/Edit/Module.bsl'],
			['designer', 'CommonCommands/Print/Ext/CommandModule.bsl'], ['edt', 'HTTPServices/Test/Module.bsl'],
			['designer', 'Ext/ManagedApplicationModule.bsl'], ['edt', 'Configuration/OrdinaryApplicationModule.bsl'],
			['designer', 'Ext/SessionModule.bsl'],
		] as const) {
			const target = { ...e.target, format, uri: vscode.Uri.file(path.join(e.dir, relative)).toString() };
			const { moduleInfo } = createModuleInfo(e.project, target);
			await assertAccesses(lines, [[1, 'Ссылка', 'ИНН']], {
				...context, bsl: { ...context.bsl, moduleInfo },
				metadata: { ...context.metadata, owner: async () => assert.fail(relative) },
			});
		}
	});

	test('В объектном и нераспознанном модуле запрашивает владельца и сохраняет неполноту', async () => {
		const lines = ['Значение = 1;'];
		const context = contextFor(lines, [], catalog);
		for (const relative of ['Catalogs/Goods/Ext/ObjectModule.bsl', 'Other/Test.bsl']) {
			const target = { ...e.target, uri: vscode.Uri.file(path.join(e.dir, relative)).toString() };
			const { moduleInfo } = createModuleInfo(e.project, target);
			await assertAccesses(lines, [], {
				...context, bsl: { ...context.bsl, moduleInfo }, metadata: { ...context.metadata, owner: async () => {
					const owner = await context.metadata.owner();
					assert.equal(owner.status, 'ready');
					return { ...owner, moduleKind: 'object', complete: false, incomplete: { key: 'partial', reason: 'Нет данных' } };
				} },
			}, [{ code: 'partial', reason: 'Нет данных' }]);
		}
	});

	test('Проверяет стандартные и прикладные реквизиты восьми видов ссылок', async () => {
		const objects = types.map(([kind, standard]) => ({
			kind, name: 'ОбъектПроверки', attributes: [attribute(standard), attribute('РеквизитПроверки')], tabularSections: [],
		}));
		const owner = {
			kind: 'Document', name: 'Владелец', tabularSections: [],
			attributes: objects.map(({ kind, name }, index) => attribute(`Поле${index}`, [`cfg:${kind}Ref.${name}`])),
		} satisfies ObjectMetadata;
		const lines = objects.flatMap(({ attributes }, index) => attributes.map(({ name }) =>
			`Значение = ЭтотОбъект.Поле${index}.${name};`));
		const expected = objects.flatMap(({ attributes }, index) => attributes.map(({ name }, offset) =>
			[index * attributes.length + offset, 'ЭтотОбъект.Поле' + index, name] as const));
		await assertAccesses(lines, expected, contextFor(lines, objects, owner));
	});

	test('#124: у записи последнего поля предшествующее обращение к ссылке остаётся чтением', async () => {
		const lines = ['Ref = Catalogs.Контрагенты.EmptyRef();', 'Ref.Родитель.Код = 1;'];
		const context = contextFor(lines, [catalog]);
		const facts = await assertAccesses(lines, [
			[1, 'Ref', 'Родитель'], [1, 'Ref.Родитель', 'Код', 'Код', 'write'],
		], context);
		const incomplete = [{ code: 'partial', reason: 'Нет данных' }];
		const result = await script.check({ ...context, bsl: { ...context.bsl, memberAccesses: async () => ({ ...facts, incomplete }) } });
		assert.deepEqual(result, { issues: [{
			message: 'Чтение реквизита "Родитель" по ссылке. В серверном коде используйте '
				+ 'ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Ref, "Родитель").',
			location: { uri: context.target.uri, range: {
				start: { line: 1, character: 4 }, end: { line: 1, character: 12 },
			} },
		}], unchecked: [{ code: 'partial', reason: 'Нет данных' }] });
	});

	test('Разбирает цепочки, литерал и локальную переменную в скобках с учётом контекста клиента', async () => {
		const owner = {
			kind: 'Document', name: 'Продажа', attributes: [attribute('Контрагент', ['cfg:CatalogRef.Контрагенты'])],
			tabularSections: [{ name: 'Строки', attributes: [attribute('Покупатель', ['cfg:CatalogRef.Контрагенты'])] }],
		} satisfies ObjectMetadata;
		const lines = [
			'&НаКлиенте',
			'Процедура Проверить(НеизвестноеИмя)',
			'    ДокументОбъект = Документы.Продажа.ПолучитьСсылку(Идентификатор).ПолучитьОбъект();',
			'    Значение = ДокументОбъект.Контрагент.иНН;',
			'    Ссылка = Справочники.кОНТРАГЕНТЫ.НайтиПоКоду("1");',
			'    Значение = Ссылка["Родитель"].ИНН;',
			'    Если НеизвестноеИмя = "Код" Тогда',
			'        Имя = "Код";',
			'    Иначе',
			'        Имя = "код";',
			'    КонецЕсли;',
			'    Значение = Ссылка[(Имя)];',
			'    Имя = НеизвестноеИмя;',
			'    Значение = Ссылка[Имя];',
			'    Значение = Ссылка["ПридуманноеПоле"];',
			'    Значение = ЭтотОбъект.Строки[0].Покупатель.Code;',
			'    Структура = Новый Структура("Покупатель", Ссылка);',
			'    Значение = Структура.Покупатель.ИНН;',
			'КонецПроцедуры',
		];
		const context = contextFor(lines, [catalog], owner);
		const facts = await assertAccesses(lines, [
			[3, 'ДокументОбъект.Контрагент', 'иНН'], [5, 'Ссылка', 'Родитель'], [5, 'Ссылка["Родитель"]', 'ИНН'],
			[11, 'Ссылка', 'Имя', 'Код'], [15, 'ЭтотОбъект.Строки[0].Покупатель', 'Code'], [17, 'Структура.Покупатель', 'ИНН'],
		], context);
		const row = facts.records.find(r => r.range.start.line === 15 && r.name === 'Покупатель')!;
		assert.equal(row.alternatives[0].mode, 'row');
		const receiver = row.alternatives[0].receiverType;
		assert.ok(receiver);
		const resolved = await context.metadata.resolveMember(receiver, row.name);
		assert.equal(resolved.status, 'ready');
		assert.equal(resolved.member.present[0].member?.name, row.name);
		assert.deepEqual(facts.records.find(r => r.range.start.line === 5 && r.name === 'Родитель')?.receiverRange,
			{ start: { line: 5, character: 15 }, end: { line: 5, character: 21 } });
	});

	test('После слияния сохраняет порядок альтернатив и неизвестное значение пропущенной ветви', async () => {
		const lines = [
			'If Flag Then', 'X = Catalogs.A.FindByCode("1");',
			'ElsIf Other Then', 'Y = Catalogs.A.FindByCode("2");',
			'Else', 'X = Catalogs.B.FindByCode("3");', 'EndIf;',
			'U = X.Код;', 'V = Y.Код;',
			'Z = Catalogs.A.FindByCode("1");', 'If Flag Then Z = Catalogs.B.FindByCode("2"); EndIf;',
			'W = Z.Код;',
		];
		const context = contextFor(lines, ['A', 'B'].map(name => ({ ...catalog, name })));
		const result = await localMemberAnalysis(context)();
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.records.map(r => [r.receiverText, r.name, r.alternatives.map(a => a.object?.name ?? a.mode)]),
			[['X', 'Код', ['A', 'unknown', 'B']], ['Y', 'Код', ['unknown', 'A']], ['Z', 'Код', ['B', 'A']]]);
	});

	test('Неизвестная локальная переменная после условия скрывает реквизит владельца', async () => {
		const lines = ['До = Родитель.Код;', 'If Flag Then Родитель = UnknownCall(); EndIf;', 'После = Родитель.Код;'];
		const result = await localMemberAnalysis(contextFor(lines, [], catalog))();
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.records.map(r => [r.range.start.line, r.receiverText, r.name]), [[0, 'Родитель', 'Код']]);
	});

	test('После слияния ветвей подтверждает реквизит у каждого возможного типа и забывает переприсвоение', async () => {
		const other = {
			kind: 'Catalog', name: 'Организации', attributes: [attribute('Код')], tabularSections: [],
		} satisfies ObjectMetadata;
		const owner = {
			kind: 'Document', name: 'Продажа', tabularSections: [], attributes: [
				attribute('ОднаИзСсылок', ['cfg:CatalogRef.Контрагенты', 'cfg:CatalogRef.Организации']),
				attribute('СсылкаИлиСтрока', ['cfg:CatalogRef.Контрагенты', 'xs:string']),
			],
		} satisfies ObjectMetadata;
		const lines = [
			'Процедура Проверить(Условие, НеизвестноеЗначение)',
			'    Значение = ЭтотОбъект.ОднаИзСсылок.Код;',
			'    Значение = ЭтотОбъект.СсылкаИлиСтрока.ИНН;',
			'    Если Условие Тогда',
			'        Ссылка = Справочники.Контрагенты.НайтиПоКоду("1");',
			'    Иначе',
			'        Ссылка = Справочники.Организации.НайтиПоКоду("1");',
			'    КонецЕсли;',
			'    Значение = Ссылка.Код;',
			'    Значение = Ссылка.ИНН;',
			'    Если Условие Тогда',
			'        Ссылка = НеизвестноеЗначение;',
			'    КонецЕсли;',
			'    Значение = Ссылка.Код;',
			'КонецПроцедуры',
		];
		const context = contextFor(lines, [catalog, other], owner);
		const calls: string[][] = [];
		const expected = [[1, 'ЭтотОбъект.ОднаИзСсылок', 'Код'], [8, 'Ссылка', 'Код']] as const;
		const projection = await assertAccesses(lines, expected, { ...context, metadata: {
			...context.metadata, resolveMembers(items) {
				calls.push(items.map(item => item.type.alternatives[0].object!.name + '.' + item.name));
				return context.metadata.resolveMembers!(items);
			},
		} });
		assert.deepEqual(calls.filter(group => group.length > 1), [['Контрагенты.код', 'Организации.код']]);
		const consumer: RuleDefinition = require(fixturePath('codeStyle', 'partial-attribute.cjs'));
		const partial = projection.records.filter(r => r.range.start.line === 9);
		const check = (facts: Awaited<ReturnType<RuleContext['bsl']['memberAccesses']>>) =>
			consumer.check({ ...context, bsl: { ...context.bsl, memberAccesses: async () => facts } });
		const issues = await check(projection);
		assert.ok(Array.isArray(issues));
		assert.deepEqual(issues.map(issue => issue.location), [{ uri: context.target.uri, range: {
			start: { line: 9, character: 22 }, end: { line: 9, character: 25 },
		} }]);
		assert.deepEqual(partial.map(r => [r.range.start.line, r.receiverText, r.name]), [[9, 'Ссылка', 'ИНН']]);
		assert.deepEqual(partial[0].alternatives.map(a => [a.object?.name, a.state]), [['Контрагенты', 'present'], ['Организации', 'absent']]);
		const legacy = contextFor(lines, [catalog, other], owner);
		await assertAccesses(lines, expected, { ...legacy, metadata: { ...legacy.metadata, resolveMembers: () => undefined } });
		const missing = ['Значение = ЭтотОбъект.ОднаИзСсылок.ИНН;'];
		await assertAccesses(missing, [], contextFor(missing, [catalog, other], owner));
		const unknown = contextFor(lines, [catalog, other], owner);
		const unresolved = await localMemberAnalysis({ ...unknown, metadata: { ...unknown.metadata,
			resolveMember: async (type, name) => type.alternatives[0].object?.name === 'Организации' && name === 'инн'
				? { status: 'skipped', reason: 'Нет сведений об организации' } : unknown.metadata.resolveMember(type, name),
		} })({ filter: { names: ['ИНН'] } });
		assert.equal(unresolved.status, 'ready');
		assert.deepEqual(unresolved.records.find(r => r.range.start.line === 9)?.alternatives.map(a => a.state), ['present', 'unknown']);
		assert.deepEqual(await check(unresolved), []);
		assert.deepEqual(unresolved.incomplete, [{ code: 'metadata-member-unknown', reason: 'Нет сведений об организации' }]);
	});

	test('#126: подтверждённое поле сохраняет неполный тип у обоих способов разрешения', async () => {
		const owner = { ...catalog, name: 'Владелец', attributes: [attribute('Ссылка', ['cfg:CatalogRef.Контрагенты'])] };
		const data = { ...catalog, attributes: [attribute('Чужое', ['cfg:CatalogRef.Недоступен'])] };
		const lines = ['Значение = ЭтотОбъект.Ссылка.Чужое;'];
		for (const batch of [true, false]) {
			const context = contextFor(lines, [data], owner);
			const reads: string[] = [];
			const result = await localMemberAnalysis({ ...context, metadata: { ...context.metadata,
				resolveMembers(items) {
					if (!batch) { return undefined; }
					const answers = context.metadata.resolveMembers(items);
					if (answers) { reads.push(...items.map(item => item.name)); }
					return answers;
				},
				resolveMember(type, name) {
					reads.push('single:' + name);
					return context.metadata.resolveMember(type, name);
				},
			} })({ filter: { names: ['ЧУЖОЕ'] } });
			assert.equal(result.status, 'ready');
			assert.deepEqual(reads, ['single:ссылка', batch ? 'чужое' : 'single:чужое']);
			assert.equal(result.records.length, 1);
			const [variant] = result.records[0].alternatives;
			assert.equal(variant.state, 'present');
			const type = variant.resolution?.present[0].member?.type;
			assert.ok(type && !type.complete);
			const known = await context.metadata.resolveType(type);
			assert.equal(known.status, 'ready');
			assert.strictEqual(known.type, type);
		}
	});

	test('#79: смешанный шаг ждёт тип ссылки из менеджера и целиком использует resolveMember', async () => {
		const lines = [
			'Если Условие Тогда',
			'    Ссылка = ЭтотОбъект.Партнер;',
			'Иначе',
			'    Ссылка = Справочники.Организации.НайтиПоКоду("1");',
			'КонецЕсли;',
			'Значение = Ссылка.Код;',
		];
		const owner = { ...catalog, name: 'Владелец', attributes: [attribute('Партнер', ['cfg:CatalogRef.Контрагенты'])] };
		const context = contextFor(lines, [catalog, { ...catalog, name: 'Организации' }], owner);
		const started = deferred<void>(), release = deferred<void>();
		const reads: string[] = [];
		const result = assertAccesses(lines, [[5, 'Ссылка', 'Код']], { ...context, metadata: {
			...context.metadata,
			resolveMembers: () => assert.fail('Смешанный шаг нельзя объединять'),
			async resolveType(description) {
				if ('representation' in description && description.representation === 'reference') {
					started.resolve();
					await release.promise;
				}
				return context.metadata.resolveType(description);
			},
			resolveMember(type, name) {
				if (name === 'код') { reads.push(type.alternatives[0].object!.name); }
				return context.metadata.resolveMember(type, name);
			},
		} });
		try {
			await within(Promise.race([started.promise, result]));
			assert.deepEqual(reads, ['Контрагенты']);
		} finally { release.resolve(); }
		await result;
		assert.deepEqual(reads, ['Контрагенты', 'Организации']);
	});

	test('#79: при завершении B → A последняя причина A, первая ошибка B', async () => {
		const lines = ['Значение = ЭтотОбъект.Ссылка.Код;'];
		const owner = { ...catalog, name: 'Владелец', attributes: [
			attribute('Ссылка', ['cfg:CatalogRef.А', 'cfg:CatalogRef.Б']),
		] };
		for (const reject of [false, true]) {
			const context = contextFor(lines, ['А', 'Б'].map(name => ({ ...catalog, name })), owner);
			const run = () => assertAccesses(lines, [], { ...context, metadata: {
				...context.metadata, resolveMembers(items) {
					if (items.length !== 2) { return undefined; }
					const gates = items.map(() => deferred<void>());
					queueMicrotask(() => { gates[1].resolve(); gates[0].resolve(); });
					return items.map(async ({ type }, i) => {
						await gates[i].promise;
						const reason = type.alternatives[0].object!.name;
						if (reject) { throw new Error(reason); }
						return { status: 'skipped' as const, reason };
					});
				},
			} }, [{ code: 'metadata-member-unknown', reason: 'А' }]);
			if (reject) { await assert.rejects(run(), { message: 'Б' }); }
			else { await run(); }
		}
	});

	test('После ветвей препроцессора повторно использует владельца и сохраняет текст цепочки без комментария', async () => {
		const lines = [
			'#Если Клиент Тогда',
			'    Ссылка = Родитель;',
			'#Иначе',
			'    Ссылка = Справочники.контрагенты.ПустаяСсылка();',
			'#КонецЕсли',
			'Значение = Ссылка. // комментарий',
			'    Родитель["Код"];',
		];
		const context = contextFor(lines, [], catalog);
		const facts = await assertAccesses(lines, [[6, 'Ссылка', 'Родитель'], [6, 'Ссылка. Родитель', 'Код']], context);
		const issues = facts.output;
		assert.ok(Array.isArray(issues));
		assert.equal(issues.length, 2);
		assert.equal(issues[1].message, 'Чтение реквизита "Код" по ссылке. В серверном коде используйте '
			+ 'ОбщегоНазначения.ЗначениеРеквизитаОбъекта(Ссылка. Родитель, "Код").');
	});

	test('При ошибке разрешения вариантов ссылки передаёт её движку', async () => {
		const context = contextFor([
			'Ссылка = ?(Условие, Справочники.Контрагенты.ПустаяСсылка(), Справочники.Организации.ПустаяСсылка());',
			'Значение = Ссылка.Код;',
		], [catalog, { ...catalog, name: 'Организации' }]);
		const failure = new Error('Недоступны метаданные организаций');
		await assert.rejects(async () => localMemberRule(script).check({
			...context, metadata: { ...context.metadata, resolveMember: async () => { throw failure; } },
		}), failure);
	});

	test('Учитывает ранний выход, вложенный цикл и неявное изменение переменной модуля', async () => {
		const ref = 'Справочники.Контрагенты.НайтиПоКоду("1")';
		const object = 'Справочники.Контрагенты.СоздатьЭлемент()';
		const lines = [
			'Перем МодульнаяСсылка;',
			'Процедура ПодменитьСсылку()',
			`    МодульнаяСсылка = ${object};`,
			'КонецПроцедуры',
			'Процедура Проверить(Условие, Остановить, Коллекция)',
			`    Ссылка = ${ref};`,
			'    Пока Условие Цикл',
			'        Если Остановить Тогда',
			`            Ссылка = ${object};`,
			'            Прервать;',
			'        КонецЕсли;',
			`        Ссылка = ${ref};`,
			'    КонецЦикла;',
			'    Значение = Ссылка.ИНН;',
			`    Ссылка = ${ref};`,
			'    Пока Условие Цикл',
			'        Значение = Ссылка.ИНН;',
			'        Для Каждого Ссылка Из Коллекция Цикл',
			'        КонецЦикла;',
			'    КонецЦикла;',
			`    МодульнаяСсылка = ${ref};`,
			'    ПодменитьСсылку();',
			'    Значение = МодульнаяСсылка.ИНН;',
			'КонецПроцедуры',
		];
		await assertAccesses(lines, [], contextFor(lines, [catalog]));
	});

	test('Пропускает методы, табличную часть, поля объекта и структуры, комментарий и текст запроса', async () => {
		const owner = {
			kind: 'Document', name: 'Продажа', attributes: [attribute('Номер')],
			tabularSections: [{ name: 'Строки', attributes: [] }],
		} satisfies ObjectMetadata;
		const lines = [
			'Процедура Проверить(СсылкаКонтрагента)',
			'    Ссылка = Документы.Продажа.ПолучитьСсылку(Идентификатор);',
			'    Значение = Ссылка.Строки;',
			'    Значение = Ссылка.Номер();',
			'    ДокументОбъект = Ссылка.ПолучитьОбъект();',
			'    Значение = ДокументОбъект.Номер;',
			'    Структура = Новый Структура("Номер", 1);',
			'    Значение = Структура.Номер;',
			'    Выборка = Запрос.Выполнить().Выбрать();',
			'    Значение = Выборка.Номер;',
			'    Значение = СсылкаКонтрагента.ИНН;',
			'    // Значение = Ссылка.Номер;',
			'    Запрос.Текст = "ВЫБРАТЬ',
			'        | Ссылка.Номер ИЗ Документ.Продажа КАК Ссылка";',
			'КонецПроцедуры',
		];
		await assertAccesses(lines, [], contextFor(lines, [catalog, owner]));
	});

	test('ID-042-08-0001: неизвестный получатель сохраняет чтение ссылок в индексе и аргументе', async () => {
		const lines = [
			'Ссылка = Справочники.Контрагенты.НайтиПоКоду("1");',
			'Результат = X' + '.a'.repeat(1024) + '[Ссылка.Код].b;',
			'Результат = X.a.f(Ссылка.Code);',
		];
		await assertAccesses(lines, [[1, 'Ссылка', 'Код'], [2, 'Ссылка', 'Code']], contextFor(lines, [catalog]));
	});

	test('ID-042-07-0002: граница с индексом ноль, смежные ветви и потерянная ссылка', () => {
		const lines = ['Procedure Test() Export // заголовок', 'If X Then', 'Else', 'EndIf', 'EndProcedure'];
		const context = contextFor(lines);
		const analysis = analyzeBsl({ uri: context.target.uri, version: '1', text: lines.join('\n') }, token);
		assert.equal(analysis.status, 'ready');
		const model = analysis.model;
		assert.equal(model.bodies[0].headerStart.codeIndex, 0);
		assert.doesNotThrow(() => memberAccessIndex(model, context.checkCancellation));
		const missing = model.codeTokens.slice(1);
		const foreign = [...model.codeTokens];
		const { boundary } = model.bodies[0];
		foreign[boundary.codeIndex] = { ...boundary };
		for (const codeTokens of [missing, foreign]) {
			assert.throws(() => memberAccessIndex({ ...model, codeTokens }, context.checkCancellation), /Граница блока отсутствует в токенах BSL\./u);
		}
	});

	test('#125: анализ обращений доходит до реквизита в глубоко вложенном корректном условии', async () => {
		const nesting = Array.from({ length: 3_000 }, () => 'If Flag Then');
		const lines = ['Procedure M()', 'Ref = Catalogs.Контрагенты.EmptyRef();', ...nesting,
			'Value = Ref.Code;', ...nesting.map(() => 'EndIf;'), 'EndProcedure'];
		const result = await localMemberAnalysis(contextFor(lines, [catalog]))();
		assert.equal(result.status, 'ready');
		assert.deepEqual(result.records.map(row => [row.receiverText, row.name, row.range.start.line]), [['Ref', 'Code', nesting.length + 2]]);
		assert.deepEqual(result.incomplete, []);
	});

	test('Сохраняет штатный пропуск анализа и отмену проверки', async () => {
		assert.deepEqual(await localMemberRule(script).check({
			...contextFor(['Текст = "Незакрытая строка']),
			metadata: unusedContextMethods.metadata,
		}), { status: 'skipped' });
		const context = contextFor(['Текст = "Строка";']);
		const cancellation = new vscode.CancellationTokenSource();
		try {
			const check = { ...context, ...ruleCancellation(cancellation.token) };
			await assert.rejects(async () => localMemberRule(script).check({
				...check, metadata: { ...check.metadata, owner: async () => {
					cancellation.cancel();
					return { status: 'skipped', reason: 'Отмена' };
				} },
			}), /отменена/iu);
			await assert.rejects(async () => script.check({
				...check, bsl: { ...check.bsl, memberAccesses: async () => assert.fail('Анализ после отмены не запускается') },
			}), /отменена/iu);
		} finally { cancellation.dispose(); }
	});

	test('Worker учитывает применимость общего реквизита и изменение его метаданных', async function () {
		const jar = process.env.MD_SPARROW_JAR;
		if (!jar) { this.skip(); }
		this.timeout(60_000);
		const header = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" ' +
			'xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema" ' +
			'xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" version="2.21">';
		await e.write('Configuration.xml', header + '<Configuration uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60001">' +
			'<Properties><Name>Test</Name></Properties><ChildObjects><Catalog>Контрагенты</Catalog>' +
			'<CommonAttribute>Регион</CommonAttribute></ChildObjects></Configuration></MetaDataObject>');
		await e.write('Catalogs/Контрагенты.xml', header + '<Catalog uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60002">' +
			'<Properties><Name>Контрагенты</Name><CodeLength>9</CodeLength>' +
			'<StandardAttributes><xr:StandardAttribute name="Code"/></StandardAttributes></Properties><ChildObjects>' +
			'<Attribute uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60004"><Properties><Name>НеизвестноеПоле</Name>' +
			'<Type><v8:TypeSet>cfg:DefinedType.Неизвестный</v8:TypeSet></Type></Properties></Attribute>' +
			'</ChildObjects></Catalog></MetaDataObject>');
		const commonAttribute = (use: 'Use' | 'DontUse') => e.write('CommonAttributes/Регион.xml', header +
			'<CommonAttribute uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60003"><Properties><Name>Регион</Name>' +
			'<Type><v8:Type>xs:string</v8:Type></Type><AutoUse>DontUse</AutoUse><Content><xr:Item>' +
			`<xr:Metadata>Catalog.Контрагенты</xr:Metadata><xr:Use>${use}</xr:Use>` +
			'</xr:Item></Content></Properties></CommonAttribute></MetaDataObject>');
		const commonUri = canonicalFileUri(vscode.Uri.file(await commonAttribute('Use')).toString());
		const moduleUri = vscode.Uri.file(await e.write('Catalogs/Контрагенты/Ext/ObjectModule.bsl', [
			'ПолученныйКод = Ссылка.Код;',
			'ПолученныйРегион = Ссылка.Регион;',
			'Результат = X' + '.a'.repeat(1024) + '[Ссылка.Код].b;',
			'Результат = X.a.f(Ссылка.Код);',
			'Результат = ЭтотОбъект.НеизвестноеПоле.Код;',
		].join('\n'))).toString();
		const definition = { ...script, check: () => assert.fail('Ожидалось выполнение проверки в Worker') };
		const settings = { ...effective, category: definition.category, severity: 'error' } as const;
		const { project, store } = e;
		store.setRuleRevisions(project.key, { [definition.id]: settings.revision });
		const pool = new WorkerPool(path.join(root, 'out/codeStyle/worker.js'), 1);
		const provider = new BslSourceProvider(new MetadataSourceProvider(createMockExtensionContext(e.root, e.root),
			key => store.inventoryRevision(key)));
		const engine = callbackEngine();
		const bindings = new Map([[definition.id, { id: definition.id, kind: 'module' as const, definitionRevision: 1,
			path: scriptPath, fingerprint: fingerprint(scriptPath) }]]);
		const workspace = vscode.workspace as { getConfiguration: typeof vscode.workspace.getConfiguration };
		const previous = workspace.getConfiguration;
		workspace.getConfiguration = (section, scope) => {
			const config = previous(section, scope);
			if (section !== '1c-platform-tools' || !(scope instanceof vscode.Uri) || !sameProjectRoot(scope.fsPath, e.root)) { return config; }
			const overrides: Record<string, string> = {
				'components.path.metadataJar': jar,
				'components.path.java': process.env.MD_SPARROW_JAVA ?? 'java',
			};
			return { ...config, get: (key: string, fallback?: unknown) => overrides[key] ?? config.get(key, fallback) } as vscode.WorkspaceConfiguration;
		};
		let sequence = 0;
		let targetKey: string | undefined;
		const run = async () => {
			const selection = targetKey ? { targetKeys: [targetKey] } : { files: [moduleUri] };
			const { targets: [target] } = await provider.enumerate(project, selection, token);
			assert.ok(target);
			targetKey = target.targetKey;
			const runId = `test-${++sequence}`;
			const { pairs: [pair] } = await engine.checkTarget(project, target, provider, [definition],
				{ [definition.id]: settings }, token, uri => store.fileGeneration(uri), () => token, createConfigurationCache(),
				{ runId, pool, bindings, dispatch: (_token, start) => start() });
			assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
			assert.ok(pair.unchecked?.some(reason => reason.code === 'type-definition'), JSON.stringify(pair.unchecked));
			assert.ok(pair.dependencies.some(({ uri }) => uri === commonUri), JSON.stringify(pair.dependencies));
			assert.ok(await store.commit(issuedTicket(store, {
				runId, sequence, project, projectKey: project.key, ruleId: definition.id, ruleDefinitionRevision: 1,
				area: 'bsl', category: settings.category, severity: settings.severity, target, settingsRevision: settings.revision,
				sourceVersion: pair.sourceVersion, dependencies: pair.dependencies, cancellation: token,
			}), pair.issues));
			return pair.issues.map(({ location }) => location.range.start.line);
		};
		try {
			await pool.start();
			assert.deepEqual(await run(), [0, 1, 2, 3]);
			await commonAttribute('DontUse');
			store.bumpInventory(project.key);
			assert.equal(store.invalidateUri(commonUri)[0]?.targetUri, canonicalFileUri(moduleUri));
			assert.deepEqual(store.getIssues({ ruleId: definition.id }), []);
			assert.deepEqual(await run(), [0, 2, 3]);
		} finally {
			workspace.getConfiguration = previous;
			await pool.dispose();
			await stopMdSparrowResidents();
		}
	});
});
