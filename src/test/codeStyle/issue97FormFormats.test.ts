import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { readFormFixtureJson } from './formReadFixture';
import { analyzeFormParts } from '../../features/codeStyle/analysis/forms/analyzeForm';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import type { StructuralReply } from '../../features/codeStyle/contracts/form';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import { selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { normalizeFormSelection } from '../../features/codeStyle/analysis/forms/selection';

suite('Task 97: сохранённые Designer/EDT файлы и настоящий MD-Sparrow (опциональный JAR)', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': единая структура из реального read-json, без синтетического JSON', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); return; }
			this.timeout(60_000);
			const formXml = fixturePath('codeStyle', 'task97', format, format === 'designer' ? 'Form.xml' : 'Form.form');
			const model = createFormModel(await readFormFixtureJson(jar, 'cf-form-content-get', {
				formXml, ...(format === 'designer' && {schemaVersion: 'V2_21'}),
			}), true);
			const parts = selectFormParts(model, normalizeFormSelection({select:[
				{section:'items'}, {section:'attributes'}, {section:'commands'}, {section:'events'}, {section:'dataPaths'},
				{section:'rootAttributes',fields:['main','types','dynamicListPresent']},
			]}), () => {});
			const sections = parts.parts;
			const items = sections.find((p): p is StructuralReply => p.section==='items');
			const attributes = sections.find((p): p is StructuralReply => p.section==='attributes');
			const commands = sections.find((p): p is StructuralReply => p.section==='commands');
			const events = sections.find((p): p is StructuralReply => p.section==='events');
			const paths = sections.find(p=>p.section==='dataPaths');
			assert.ok(items?.records.some(r=>r.name==='Save' && r.type==='Button'));
			assert.ok(commands?.records.some(r=>r.name==='SaveDocument' && r.action==='DoSave'));
			assert.ok(events?.records.some(r=>r.name==='OnOpen' && r.handler==='WhenOpened'));
			const rows = attributes?.records.find(r=>r.name==='Rows');
			assert.ok(rows);
			assert.ok(attributes?.records.some(r=>r.parentKey===rows.key && r.name==='Number'));
			const roots=sections.find(p=>p.section==='rootAttributes');
			assert.ok(roots?.rootsComplete && roots.mainCertain);
			assert.deepEqual(roots.records.map(r=>r.name),['Title','Rows','List']);
			assert.ok(roots.records.every(r=>r.main===false));
			assert.deepEqual(roots.records.filter(r=>r.dynamicListPresent).map(r=>r.name),['List']);
			const list = attributes?.records.find(r=>r.name==='List');
			assert.ok(list?.dynamicList, 'Не обещать dynamicList, если версия Java его не поставляет');
			assert.ok(paths?.records.some(r=>r.rawPath==='Title' && r.rootFound));
			const analysis = await analyzeFormParts(parts, { uri: formXml, sourceKey: format, targetKey: format,
				version: 'fixture', format }, {
				check: () => {}, metadata: {} as MetadataApi,
				moduleFacts: async () => { throw new Error('Неполные колонки не требуют чтения модуля'); },
			});
			const reportedPaths = analysis.parts.find(p => p.section === 'dataPaths');
			assert.equal(reportedPaths?.coverage.complete, false);
			assert.deepEqual(reportedPaths?.records.filter(record => record.rawPath).map(record => [record.rawPath, record.state]), [
				['Title', 'present'], ['Rows.Missing', 'unknown'], ['List.Missing', 'unknown'],
			]);
		});
	}
});
