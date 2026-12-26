import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { readFormFixtureJson } from './formReadFixture';
import { createFormModel } from '../../features/codeStyle/analysis/forms/formModel';
import { selectFormParts } from '../../features/codeStyle/analysis/forms/formSelection';
import { createContextAssignmentResolver } from '../../features/codeStyle/analysis/forms/contextAssignments';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { assignmentFacts } from '../../features/codeStyle/analysis/bsl/assignmentFacts';

suite('Task 100: настоящий MD-Sparrow, основной реквизит и режим совместимости', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': данные свойств и формы приводят к реальной несовместимости', async function () {
			const jar = process.env.MD_SPARROW_JAR;
			if (!jar) { this.skip(); return; }
			this.timeout(90_000);
			const designer = format === 'designer';
			const formXml = fixturePath('codeStyle', 'task100', designer ? 'Form.xml' : 'Form.form');
			const configurationXml = designer
				? fixturePath('codeStyle', 'task35-platform', 'cf', 'Configuration.xml')
				: fixturePath('codeStyle', 'task100', 'Configuration.mdo');
			const rawForm = await readFormFixtureJson(jar, 'cf-form-content-get', { formXml, ...(designer && { schemaVersion: 'V2_21' }) });
			const { compatibilityMode } = await readFormFixtureJson(jar, 'cf-configuration-properties-get',
				{ configurationXml, ...(designer && { schemaVersion: 'V2_20' }) });
			assert.equal(typeof compatibilityMode, 'string');
			const input = selectFormParts(createFormModel(rawForm, true),
				{ select: [{ section: 'contextAssignments', filter: { names: ['ChoiceParameters'] } }] }, () => {});
			const part = input.parts[0];
			assert.ok(part.section === 'contextAssignments' && part.projection?.mainCertain && part.projection.main);
			assert.equal(part.projection.main.name, 'Объект');
			assert.deepEqual(part.projection.attributes, [], 'Незапрошенные корни не пересылаются');
			const uri = 'file:///Module.bsl';
			const facts = assignmentFacts(analyzeBsl({ uri, version: '1',
				text: '&AtServer\nProcedure Open()\nChoiceParameters = New Array;\nEndProcedure' }, { isCancellationRequested: false }));
			assert.equal(facts.assignments.length, 1);
			const resolve = createContextAssignmentResolver({ properties: async () => { throw Error("Не нужны свойства метаданных"); }, resolveType: async () => { throw Error('Не нужен обход метаданных'); } });
			const answer = await resolve(facts.assignments[0], uri, { ...part.projection, compatibilityMode });
			assert.deepEqual([answer.binding, answer.expectedTypes, answer.actualType, answer.compatibility],
				['platform-property', ['FixedStructure'], 'Array', 'incompatible'], 'Режим из JAR: ' + compatibilityMode);
		});
	}
});
