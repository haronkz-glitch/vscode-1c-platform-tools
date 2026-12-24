import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as ruleValidation from '../../features/codeStyle/core/ruleCatalog/validateRule';
import * as ruleContract from '../../features/codeStyle/contracts/rule';
import * as targetsContract from '../../features/codeStyle/contracts/targets';
import * as diagnosticsContract from '../../features/codeStyle/contracts/diagnostics';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { loadSubject } from './loadSubject';
import { comparePlatformToolsVersions } from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { LocalCancellation } from '../../features/codeStyle/cache/hostCache';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { readSelectedFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { normalizeFormSelection } from '../../features/codeStyle/analysis/forms/selection';
import { formSupplement, readFormPropertySnapshot } from '../../features/codeStyle/sources/forms/formPropertyRead';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { validRequest } from '../../features/codeStyle/workers/workerProtocol';
import type { FormPartsReply, FormSelection } from '../../features/codeStyle/contracts/form';
import type { SourceRequest } from '../../features/codeStyle/core/requests/targetData';
const exec = promisify(execFile);
const dir = (...p: string[]) => fixturePath('codeStyle', 'task102', ...p);
const noLookup = async () => {
	throw Error('Лишнее чтение метаданных.');
};
const noCheck = async () => {};
const dto = {
	items: [
		{
			type: 'Table',
			name: 'Products',
			id: '1',
			dataPath: 'List',
			items: [{ type: 'InputField', name: 'Link', id: '2', dataPath: 'List.Ref' }],
		},
		{ type: 'InputField', name: 'Организация', id: '3', width: '14', title: 'Организация', visible: true },
	],
	attributes: [
		{ name: 'List', type: { types: ['DynamicList'] }, dynamicList: { mainTable: 'Catalog.Goods' } },
		{ name: 'OtherList', type: { types: ['DynamicList'] }, dynamicList: { mainTable: 'Catalog.Goods' } },
	],
	events: [],
	parameters: [],
	commands: [],
};
const items = (...propertyNames: string[]) =>
	normalizeFormSelection({
		select: [{ section: 'items', fields: ['propertyFacts'], filter: { names: ['Организация'], propertyNames } }],
	});
const fields = (filter: object, fields: string[]) =>
	normalizeFormSelection({ select: [{ section: 'dynamicListFields', fields, filter }] });
function firstItem(result: FormPartsReply) {
	const p = result.parts[0];
	assert.ok(p.section === 'items');
	return p.records[0];
}
function listPart(result: FormPartsReply) {
	const p = result.parts[0];
	assert.ok(p.section === 'dynamicListFields');
	return p;
}
const fieldSelect = fields(
	{
		fieldNames: ['Ref', 'Ссылка'],
		columnPropertyNames: ['Width', 'UserVisible'],
		dataPropertyNames: ['UseAlways'],
	},
	['mainTableReference', 'columns', 'columnProperties', 'dataProperties'],
);
const rulePath = (id: string) => path.resolve(dir(), '../../../../../user-rules', id + '.js');
const userRule = (id: string) => require(rulePath(id));
suite('Task 102: проекции формы и два пользовательских правила', () => {
	test('B4: legacy, MD-only, пустые/неподдержанные проекции; внутренний фильтр не доступен публично', async () => {
		const c = new LocalCancellation();
		let reads = 0;
		const model = createFormModel(dto, true, async () => {
			reads++;
			throw Error('Не нужен XML');
		});
		const query = (s: FormSelection) => readSelectedFormParts(model, s, c.token, noLookup);
		assert.deepEqual(
			firstItem(await query(items('Width', 'Title', 'Visible'))).propertyFacts?.map((f) =>
				f.state === 'present' ? f.value : null,
			),
			['14', 'Организация', true],
		);
		assert.deepEqual(firstItem(await query(items())).propertyFacts, []);
		assert.equal((await query(items('Unsupported'))).parts[0].coverage.status, 'partial');
		for (const names of [[], ['Unsupported']]) {
			await query(fields({ dataPropertyNames: names }, ['dataProperties']));
		}
		assert.equal((await query(normalizeFormSelection(undefined))).parts.length, 8);
		assert.equal(
			(await query(normalizeFormSelection({ select: [{ section: 'items' }] }))).parts[0].section,
			'items',
		);
		assert.equal(reads, 0);
		const wire = {
			kind: 'readFormParts',
			selection: { select: [{ section: 'callArguments', filter: { names: ['Объект'] } }] },
			dynamicContext: true,
		};
		assert.throws(() => normalizeFormSelection(wire.selection));
		assert.equal(validRequest(wire as unknown as SourceRequest), true);
	});
	test('B4: отмена одного правила не прерывает общий read, другое и warm projection используют его', async () => {
		const a = new LocalCancellation(),
			b = new LocalCancellation(),
			text = await fs.readFile(dir('Form.xml'), 'utf8');
		let reads = 0,
			opened!: () => void,
			resume!: () => void,
			version = 1;
		const entered = new Promise<void>((ok) => (opened = ok)),
			gate = new Promise<void>((ok) => (resume = ok));
		const model = createFormModel(
			dto,
			true,
			formSupplement(
				'ignored',
				'designer',
				'1',
				async () => {
					assert.equal(version, 1);
				},
				async () => {
					reads++;
					opened();
					await gate;
					return text;
				},
			),
		);
		const pending = readSelectedFormParts(
			model,
			items('Width', 'Title', 'Visible', 'UserVisible'),
			a.token,
			noLookup,
		);
		await entered;
		const next = readSelectedFormParts(
			model,
			fields({ fieldNames: ['Ref'], dataPropertyNames: ['UseAlways'] }, ['dataProperties']),
			b.token,
			noLookup,
		);
		await new Promise((ok) => setImmediate(ok));
		const cancelled = assert.rejects(pending);
		a.cancel();
		await cancelled;
		resume();
		const selected = listPart(await next);
		assert.deepEqual(selected.records[0].fields[0].dataProperties, [
			{ name: 'UseAlways', state: 'present', value: true },
		]);
		assert.equal(
			firstItem(
				await readSelectedFormParts(
					model,
					items('Width', 'Title', 'Visible', 'UserVisible'),
					b.token,
					noLookup,
				),
			).propertyFacts?.length,
			4,
		);
		assert.equal(reads, 1);
		version++;
		await assert.rejects(readSelectedFormParts(model, items('UserVisible'), b.token, noLookup));
	});
	test('B2: неизвестный путь/свойство не превращается в окончательный пустой результат', async () => {
		const token = new LocalCancellation().token;
		const request = (raw: unknown, sel: FormSelection) =>
			readSelectedFormParts(createFormModel(raw, true), sel, token, noLookup);
		const orphan = listPart(
			await request({ ...dto, items: [] }, fields({ dataPropertyNames: ['UseAlways'] }, ['dataProperties'])),
		);
		assert.equal(orphan.coverage.status, 'partial');
		assert.deepEqual(orphan.coverage.unscopedReasons, []);
		const products = dto.items[0];
		const brokenTable = listPart(
			await request(
				{ ...dto, items: [{ ...products, dataPath: '~List' }] },
				fields({ tableNames: ['Products'] }, ['columns']),
			),
		);
		assert.equal(brokenTable.coverage.status, 'partial');
		assert.deepEqual(brokenTable.coverage.unscopedReasons, []);
		assert.ok(brokenTable.coverage.unresolvedItems?.some((x) => x.kind === 'table'));
		const onlyData = listPart(
			await request(
				{ ...dto, items: [{ ...products, dataPath: '' }] },
				fields({ dataPropertyNames: [] }, ['dataProperties']),
			),
		);
		assert.equal(onlyData.coverage.status, 'ready');
		assert.equal(onlyData.coverage.unresolvedItems, undefined);
		const vis = { ...dto, items: [{ ...products, items: [{ ...products.items![0], dataPath: '~List.Ref' }] }] };
		const script = userRule('form-dynamic-list-ref'),
			result = await script.check({
				settings: { options: { checkUserVisibility: true } },
				checkCancellation() {},
				analyzeForm: async (s: FormSelection) => ({ uri: 'form', parts: [listPart(await request(vis, s))] }),
			});
		assert.equal(result.issues.length, 0);
		assert.equal(result.unverifiedPropertyKeys.length, 1);
		assert.ok(result.unchecked.every((reason: { propertyKeys?: string[] }) => reason.propertyKeys?.length));
	});
	test('B5: после исправления A неполная видимость B сохраняет только ключ B', async () => {
		const table = dto.items[0];
		const columns = ['A', 'B'].map((name, i) => ({ ...table.items![0], name, id: String(i + 2) }));
		const raw = { ...dto, items: [{ ...table, items: columns }] };
		const script = userRule('form-dynamic-list-ref');
		async function run(a: string, b: string) {
			const xml = `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform"><ChildItems>
				<Table name="Products" id="1"><ChildItems>
					<InputField name="A" id="2"><UserVisible><Common>${a}</Common></UserVisible></InputField>
					<InputField name="B" id="3"><UserVisible><Common>${b}</Common></UserVisible></InputField>
				</ChildItems></Table></ChildItems></Form>`;
			const model = createFormModel(raw, true, async () => readFormPropertySnapshot(xml, 'designer'));
			return script.check({
				settings: { options: { checkUserVisibility: true } },
				checkCancellation() {},
				analyzeForm: (s: FormSelection) => readSelectedFormParts(model, s, new LocalCancellation().token, noLookup),
			});
		}
		const previous = await run('true', 'true');
		assert.equal(previous.issues.length, 2);
		const current = await run('false', 'unknown');
		assert.equal(current.issues.length, 0);
		assert.deepEqual(current.checkedPropertyKeys, [previous.issues[0].anchor]);
		assert.equal(current.unchecked.length, 1);
		assert.deepEqual(current.unchecked[0].propertyKeys, [previous.issues[1].anchor]);
	});
	test('B4: malformed, ambiguous, EDT empty visibility versus unconfirmed missing property', () => {
		const wrap = (content: string) =>
			'<f:Form xmlns:f="http://g5.1c.ru/v8/dt/form" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
			content +
			'</f:Form>';
		const row = (xml: string) => '<items xsi:type="f:FormField"><name>x</name><id>1</id>' + xml + '</items>';
		for (const value of ['', '<userVisible>garbage</userVisible>', '<userVisible><foo/></userVisible>']) {
			const m = readFormPropertySnapshot(wrap(row(value)), 'edt');
			const f = [...m.item.values()][0].get('UserVisible');
			assert.ok(
				f?.state === 'unknown' ||
					(f?.state === 'present' &&
						typeof f.value === 'object' &&
						'common' in f.value &&
						f.value.common === 'unknown'),
			);
		}
		const duplicated = readFormPropertySnapshot(wrap(row('<userVisible/>') + row('<userVisible/>')), 'edt');
		assert.equal([...duplicated.item.values()][0].get('UserVisible')?.state, 'unknown');
	});
	for (const fmt of ['designer', 'edt'] as const) {
		test('B1–B4 ' + fmt + ' через выпущенный JAR и XML extractor', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) {
				this.skip();
				return;
			}
			this.timeout(90000);
			const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'list102-'));
			try {
				const form = dir(fmt === 'designer' ? 'Form.xml' : 'Form.form'),
					params = path.join(temporary, 'read.json');
				await fs.writeFile(
					params,
					JSON.stringify({
						op: 'cf-form-content-get',
						formXml: form,
						...(fmt === 'designer' && { schemaVersion: 'V2_21' }),
					}),
				);
				const raw = JSON.parse(
					(
						await exec(process.env.MD_SPARROW_JAVA || 'java', [
							'-jar',
							jar,
							'read-json',
							'--params',
							params,
						])
					).stdout,
				);
				const token = new LocalCancellation().token,
					model = createFormModel(raw, true, formSupplement(form, fmt, '1', noCheck));
				const part = listPart(
					await readSelectedFormParts(model, fieldSelect, token, async (names) => {
						assert.deepEqual(names, ['Catalog.Goods']);
						return new Map([['Catalog.Goods', 'present']]);
					}),
				);
				const list = part.records.find((r) => r.attributeName === 'List'),
					alone = part.records.find((r) => r.attributeName === 'OtherList');
				assert.equal(list?.tableName, 'Products');
				assert.equal(list?.fields[0].columnsState, 'present');
				assert.equal(alone?.tableKey, undefined);
				assert.equal(list?.fields[1].columnsState, 'missing');
				assert.deepEqual(list?.fields[0].dataProperties?.[0], {
					name: 'UseAlways',
					state: 'present',
					value: true,
				});
				const column = list?.fields[0].columns?.[0].propertyFacts,
					visible = column?.[1];
				assert.ok(
					visible?.state === 'present' &&
						typeof visible.value === 'object' &&
						'common' in visible.value &&
						!visible.value.common,
				);
				const rule = userRule('form-dynamic-list-ref'),
					ctx = {
						checkCancellation() {},
						settings: {
							options: { checkPresence: true, checkUserVisibility: true, checkUseAlways: true },
						},
						analyzeForm: async () => ({ uri: form, parts: [part] }),
					};
				const out = await rule.check(ctx);
				assert.deepEqual(
					out.issues.map((i: { anchor: string }) => i.anchor),
					[alone!.attributeKey + ':useAlwaysRef'],
				);
			} finally {
				await fs.rm(temporary, { recursive: true, force: true });
			}
		});
	}
	test('A6/B1: independent scripts, rev gate and three independent settings stay outside built-ins', async () => {
		const validator = (v: string) =>
			loadSubject<typeof ruleValidation>('core/ruleCatalog/validateRule.ts', {
				'../../contracts/rule': ruleContract,
				'../../contracts/targets': targetsContract,
				'../../contracts/diagnostics': diagnosticsContract,
				'./ruleVersions': { ...versions, PLATFORM_TOOLS_VERSION: v },
			});
		const [before, after] = await Promise.all([validator('0.9.40-rev17'), validator('0.9.40-rev18')]);
		for (const id of ['form-dynamic-list-ref', 'form-data-by-value-to-server']) {
			const def = userRule(id);
			assert.throws(() => before.validateRule(def), /minPlatformToolsVersion/);
			assert.doesNotThrow(() => after.validateRule(def));
			assert.equal(def.execution, 'worker');
			assert.deepEqual(def.sourceKinds, ['form']);
			assert.equal(comparePlatformToolsVersions('0.9.40-rev17', def.minPlatformToolsVersion), -1);
			assert.equal(comparePlatformToolsVersions('0.9.40-rev18', def.minPlatformToolsVersion), 0);
		}
		const rule = userRule('form-dynamic-list-ref');
		for (let flags = 0; flags < 8; flags++) {
			let calls = 0;
			await rule.check({
				settings: {
					options: {
						checkPresence: !!(flags & 1),
						checkUserVisibility: !!(flags & 2),
						checkUseAlways: !!(flags & 4),
					},
				},
				checkCancellation() {},
				analyzeForm: async (s: FormSelection) => {
					calls++;
					const p = s.select[0];
					assert.ok(p.section === 'dynamicListFields');
					const f: readonly string[] = p.fields ?? [];
					assert.equal(f.includes('mainTableReference'), !!(flags & 5));
					assert.equal(f.includes('columns'), !!(flags & 3));
					assert.equal(f.includes('columnProperties'), !!(flags & 2));
					assert.equal(f.includes('dataProperties'), !!(flags & 4));
					return {
						uri: 'form',
						parts: [{ section: p.section, coverage: { unscopedReasons: [] }, records: [] }],
					};
				},
			});
			assert.equal(calls, flags ? 1 : 0);
		}
	});
});
