import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { createConfigurationCache, TargetSources } from '../../features/codeStyle/execution/targetSources';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { DataSession } from '../../features/codeStyle/workers/dataSession';
import { allowed, dataRequest, usage, type Payload, type Ref } from '../../features/codeStyle/workers/dataProtocol';
import { WorkerRules } from '../../features/codeStyle/workers/workerRules';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { ActionDispatcher } from '../../features/codeStyle/actions/dispatcher';
import { ActionRegistry } from '../../features/codeStyle/actions/registry';
import { registerActions } from '../../features/codeStyle/actions/registerActions';
import type { ActionContext } from '../../features/codeStyle/actions/types';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { metadataWriter } from './roleRightsFormats';
import { effective, environment, rule, token, withFacts } from './helpers';

const assignment = 'form-context-assignment-conflict';
const call = 'form-data-by-value-to-server';
const paths = 'form-data-path-missing-member';
const sections = ['Principal', 'Accrual', 'Interest'];
const moduleText = [
	'&НаСервере',
	'Процедура Обновить()',
	'    Поддержка = ПолучитьФункциональнуюОпцию("Поддержка");',
	'    ПараметрыВыбора = Новый Массив;',
	'    ДругаяОпция = ПолучитьФункциональнуюОпцию(ИмяОпции);',
	'КонецПроцедуры',
	'&НаКлиенте',
	'Процедура Заполнить(Команда)',
	'    Оповещение = Новый ОписаниеОповещения("ПослеПодтверждения", ЭтотОбъект);',
	'    ТекстВопроса = НСтр("ru = \'Перезаполнить?\'");',
	'    ПоказатьВопрос(Оповещение, ТекстВопроса, РежимДиалогаВопрос.ДаНет, , КодВозвратаДиалога.Нет);',
	'    Сохранить(Новый ТабличныйДокумент);',
	'    НеизвестныйМетод(Новый ТабличныйДокумент);',
	'КонецПроцедуры',
	'&НаКлиенте',
	'Процедура ПослеПодтверждения(Ответ, ДополнительныеПараметры) Экспорт',
	'    Если Ответ = КодВозвратаДиалога.Да Тогда',
	'        ЗаполнитьНаСервере();',
	'    КонецЕсли;',
	'КонецПроцедуры',
	'&НаСервере',
	'Процедура ЗаполнитьНаСервере()',
	'КонецПроцедуры',
	'&НаСервереБезКонтекста',
	'Процедура Сохранить(Данные)',
	'КонецПроцедуры',
].join('\n');
const attr = (name: string, id: number, type: string, main = false) =>
	`<Attribute name="${name}" id="${id}"><Type><v8:Type>${type}</v8:Type></Type>${main ? '<MainAttribute>true</MainAttribute>' : ''}</Attribute>`;
const section = (name: string, i: number) => `<TabularSection uuid="00000000-0000-4000-8000-00000000001${i}">
	<Properties><Name>${name}</Name><StandardAttributes><xr:StandardAttribute name="LineNumber"/></StandardAttributes></Properties><ChildObjects/></TabularSection>`;
const form = `<Form xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:v8="http://v8.1c.ru/8.1/data/core"
	xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" version="2.21">
	<ChildItems>${sections.map((name, i) =>
		`<Table name="${name}Table" id="${i * 2 + 1}"><DataPath>Объект.${name}</DataPath><ChildItems>
		 <LabelField name="${name}Line" id="${i * 2 + 2}"><DataPath>Объект.${name}.LineNumber</DataPath></LabelField>
		</ChildItems></Table>`).join('')}</ChildItems>
	<Attributes>${attr('Объект', 1, 'cfg:DocumentObject.Order', true)}${attr('Поддержка', 2, 'xs:boolean')}${attr('ДругаяОпция', 3, 'xs:boolean')}</Attributes></Form>`;

suite('Task 107: quality pass through Data, Compute, Store and listIssues', () => {
	test('exact five baseline unchecked propertyKeys disappear, real findings and independent unknown remain', async function () {
		const jarPath = process.env.MD_SPARROW_JAR;
		if (!jarPath) { this.skip(); return; }
		this.timeout(180_000);
		const e = await environment();
		const reads = new DataReads(async () => {});
		try {
			const write = metadataWriter(e.write, 'designer');
			await write('Configuration', 'Configuration', 1, '<Document>Order</Document><FunctionalOption>Поддержка</FunctionalOption><Constant>Поддержка</Constant>', '<CompatibilityMode>Version8_3_21</CompatibilityMode>');
			await write('Document', 'Order', 2, '<Form>Editor</Form>' + sections.map(section).join(''));
			await write('FunctionalOption', 'Поддержка', 3, '', '<Location>Constant.Поддержка</Location>');
			await write('Constant', 'Поддержка', 4, '', '<Type><v8:Type>xs:boolean</v8:Type></Type>');
			await e.write('Documents/Order/Forms/Editor.xml', '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><Form uuid="00000000-0000-4000-8000-000000000005"><Properties><Name>Editor</Name><FormType>Managed</FormType></Properties></Form></MetaDataObject>');
			const file = await e.write('Documents/Order/Forms/Editor/Ext/Form.xml', form);
			await e.write('Documents/Order/Forms/Editor/Ext/Form/Module.bsl', moduleText);
			reads.set(e.project.key, { runtime: { java: process.env.MD_SPARROW_JAVA ?? 'java', javaVersion: 25, jarPath }, stamp: 1, support: true, storage: e.root });
			const provider = new FormSourceProvider(new MetadataSourceProvider(reads, reads.tree), reads);
			const listing = await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
			assert.deepEqual(listing.errors, []);
			assert.equal(listing.targets.length, 1);
			const target = listing.targets[0];
			const script = path.resolve(fixturePath(), '..', '..', '..', 'user-rules', call + '.js');
			const settings = { ...effective, area: 'forms' as const, category: 'reliability' as const };
			const refs: Ref[] = [
				{ id: assignment, kind: 'builtin', definitionRevision: 1, settings },
				{ id: paths, kind: 'builtin', definitionRevision: 1, settings },
				{ id: call, kind: 'module', definitionRevision: 1, settings: { ...settings, category: 'performance' }, path: script, fingerprint: fingerprint(script) },
			];
			e.store.setRuleRevisions(e.project.key, Object.fromEntries(refs.map(r => [r.id, r.settings.revision])));
			const operation = { operationId: 1, runId: 'quality-107', projectKey: e.project.key, target,
				rules: refs.map(allowed), indices: [1, 2, 3], flags: new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT) };
			const loader = new WorkerRules();
			const config = createConfigurationCache();
			const generation = (uri: string) => e.store.fileGeneration(uri);
			const host = new TargetSources(e.project, target, provider, generation, config);
			const data = new DataSession(operation, e.project, provider, config, generation, async () => {});
			try {
				let payload: Payload | undefined;
				const prepared = await data.prepare({ type: 'prepare', operation, refs, hostIndices: [] }, loader, value => { payload = structuredClone(value); });
				assert.deepEqual(prepared.excluded, []);
				assert.ok(payload);
				const pairs = await runTarget(payload.task, refs, r => loader.load(r), token, () => token, async (id, request) =>
					structuredClone(await (dataRequest(target.sourceKind, request) ? data.request(id, request) : host.request(request, token, token, id))));
				const receipt = await data.finish(pairs.map(usage));
				assert.deepEqual(receipt.proofs.map(p => p.error), [undefined, undefined, undefined]);
				for (const [i, pair] of pairs.entries()) {
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					const ref = refs[i];
					const related = await host.dependencies({ ...pair, usedInputs: [], usedMetadataReads: undefined, usedQueryReads: undefined, usedRoleUris: undefined, usedCommonModuleFlags: undefined }, [], true);
					const ticket = withFacts({ ...e.store.ticket({ runId: operation.runId, sequence: 1, project: e.project, projectKey: e.project.key,
						ruleId: pair.ruleId, ruleDefinitionRevision: 1, area: ref.settings.area, category: ref.settings.category,
						severity: ref.settings.severity, target, settingsRevision: ref.settings.revision, sourceVersion: pair.sourceVersion, cancellation: token }),
						dependencies: [...receipt.proofs[i].dependencies, ...related] }, e.store);
					assert.ok(await e.store.commit(ticket, pair.issues, pair.checkedPropertyKeys, pair.unverifiedPropertyKeys, pair.unchecked));
				}
				const registry = new ActionRegistry();
				registerActions(registry);
				const forbidden = (): never => assert.fail('Unexpected action');
				const context: ActionContext = {
					projectRoot: e.project.root, projectKey: e.project.key,
					listRules: forbidden, getSettingsState: forbidden, getCheckModeState: forbidden, updateCheckMode: forbidden,
					getSourceSettingsState: forbidden, updateSourceSettings: forbidden, updateRuleSettings: forbidden,
					readIssueSnapshot: async () => {
						const state = e.store.query({ projectKey: e.project.key });
						return { status: 'ready', snapshot: {
							revision: 'fixture-107', project: e.project, checkMode: 'changes',
							settings: { projectKey: e.project.key, enabled: true, scanOnSave: true, maxConcurrency: 2,
								categories: { style: true, metadata: true, performance: true, security: true, reliability: true, compatibility: true },
								rules: Object.fromEntries(refs.map(ref => [ref.id, ref.settings])) },
							issues: state.issues, unchecked: state.pairStates,
							rules: refs.map(ref => ({ ...rule(ref.id, { area: ref.settings.area, category: ref.settings.category, sourceKinds: ['form'] }), origin: ref.kind === 'builtin' ? 'builtin' : 'user' })),
							sourceKeys: [target.sourceKey], targets: new Map([[target.targetKey, target]]) } };
					},
				};
				const dispatcher = new ActionDispatcher(registry, (_root, _effect, handle) => handle(context));
				const result = await dispatcher.dispatch('listIssues', { action: 'listIssues', detail: 'full', limit: 100 }, e.project.root, 'codeStyle_getIssues');
				assert.equal(result.success, true, JSON.stringify(result.error));
				const page = result.data as unknown as { status: string; checkMode: string; total: number; hasMore: boolean; items: { ruleId: string; propertyFindings?: { propertyKey: string }[] }[];
					unchecked: { ruleId: string; code: string; propertyKeys?: string[] }[] };
				assert.equal(page.status, 'ready');
				assert.equal(page.checkMode, 'changes');
				assert.equal(page.hasMore, false);
				const assignPair = pairs.find(pair => pair.ruleId === assignment);
				assert.ok(assignPair?.checkedPropertyKeys?.includes('assign:2:4'));
				const pathPair = pairs.find(pair => pair.ruleId === paths);
				assert.ok(pathPair);
				for (const [i, name] of sections.entries()) {
					const key = 'items/Table:' + (i * 2 + 1) + ':' + name.toLowerCase() +
						'table/LabelField:' + (i * 2 + 2) + ':' + name.toLowerCase() + 'line:dataPath:' +
						encodeURIComponent('Объект.' + name + '.LineNumber');
					assert.ok(pathPair.checkedPropertyKeys?.includes(key), key);
				}
				const issues = page.items.flatMap(r => (r.propertyFindings ?? []).map(f => [r.ruleId, f.propertyKey].join(':'))).sort();
				assert.deepEqual(issues, [assignment + ':assign:3:4', call + ':call:11:4'].sort());
				const unknown = page.unchecked.map(r => ({ ruleId: r.ruleId, code: r.code, propertyKeys: r.propertyKeys ?? [] }))
					.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
				assert.deepEqual(unknown, [
					{ ruleId: assignment, code: 'form-fact-unknown', propertyKeys: ['assign:4:4'] },
					{ ruleId: call, code: 'form-call-unknown', propertyKeys: ['call:12:4'] },
				].sort((a, b) => a.ruleId.localeCompare(b.ruleId)));
				assert.equal(page.total, 2);
			} finally { data.dispose(); }
		} finally { await reads.stop('now'); reads.dispose(); await e.cleanup(); }
	});
});
