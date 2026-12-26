import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { runMdSparrow } from '../../features/metadata/mdSparrowRunner';
import { MetadataReadCache } from '../../features/codeStyle/sources/metadata/metadataReadCache';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { createConfigurationCache, TargetSources } from '../../features/codeStyle/execution/targetSources';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { DataSession } from '../../features/codeStyle/workers/dataSession';
import { allowed, dataRequest, usage, type Payload, type Ref } from '../../features/codeStyle/workers/dataProtocol';
import { WorkerRules } from '../../features/codeStyle/workers/workerRules';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { metadataWriter } from './roleRightsFormats';
import { effective, environment, token, withFacts, type Environment } from './helpers';

const builtin = 'form-context-assignment-conflict';
const consumer = 'test-context-assignment-selection';
const unrelated = 'NEVER_SEND_UNREQUESTED_ATTRIBUTE';
const marker = 'MUST_STAY_IN_DATA'.repeat(100);
const moduleRelative = 'Documents/Order/Forms/Editor/Ext/Form/Module.bsl';
const formRelative = 'Documents/Order/Forms/Editor/Ext/Form.xml';
const incident = '&НаСервере\nПроцедура Проверка()\n    ПараметрыВыбора = Новый Массив;\nКонецПроцедуры\n';
const configDto = { name: 'Test', version: '1.0.0', usePurposes: [], compatibilityMode: 'DontUse' };
const formDto = {
	items: [{ id: '1', name: 'Save', type: 'Button', properties: { CommandName: 'Form.Command.Save', Hint: marker } }],
	attributes: [
		{ name: 'Объект', main: true, type: { types: ['cfg:DocumentObject.Order'] } },
		{ name: 'МодифицированностьТест', type: { types: ['xs:boolean'] } },
		{ name: 'ClientOnly', type: { types: ['xs:string'] } },
		{ name: unrelated, type: { types: ['xs:string'] } },
	],
	commands: [{ name: 'Save', action: 'Проверка' }], parameters: [{ name: 'UnusedParameter', key: true }], events: [],
	properties: { Title: marker },
};

/** Replace only the Java process boundary; all transport, cache, source and Store code is real. */
class CountingJava extends MetadataReadCache {
	formReads = 0;
	configurationReads = 0;
	mode = 'DontUse';
	async environment() {
		return { runtime: { java: 'fixture', javaVersion: 21, jarPath: 'fixture.jar' }, stamp: 1, support: true, current() {} };
	}
	protected watchSupport() { return { dispose() {} }; }
	protected run: typeof runMdSparrow = async (_runtime, args) => {
		const params = JSON.parse(await fs.readFile(args[args.indexOf('--params') + 1], 'utf8'));
		if (params.op === 'cf-form-content-get') {
			this.formReads++;
			return { exitCode: 0, stdout: JSON.stringify(formDto), stderr: '' };
		}
		assert.equal(params.op, 'cf-configuration-properties-get');
		this.configurationReads++;
		return { exitCode: 0, stdout: JSON.stringify({ ...configDto, compatibilityMode: this.mode }), stderr: '' };
	};
}

async function setup(e: Environment, reads: CountingJava) {
	const write = metadataWriter(e.write, 'designer');
	await write('Configuration', 'Configuration', 1, '<Document>Order</Document>');
	await write('Document', 'Order', 2, '<Form>Editor</Form>');
	await e.write('Documents/Order/Forms/Editor.xml', '<Form/>');
	const file = await e.write(formRelative, '<Form/>');
	const provider = new FormSourceProvider(new MetadataSourceProvider(reads, async () => {
		throw Error('Нельзя обходить всё дерево ради одной формы');
	}), reads);
	const getTarget = async () => {
		const listing = await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
		assert.deepEqual(listing.errors, []);
		assert.equal(listing.targets.length, 1);
		return listing.targets[0];
	};
	const target = await getTarget();
	assert.ok(target.form);
	const moduleUri = canonicalFileUri(target.form.moduleUri);
	assert.equal(moduleUri, canonicalFileUri(fileUri(path.join(e.dir, moduleRelative))));
	const script = path.join(e.root, 'test-context-assignments.cjs');
	// A test-only user consumer (not a shipped rule) verifies that the same API is usable from JS.
	await fs.writeFile(script, `
const assert = require('node:assert/strict');
const section = 'contextAssignments';
module.exports = {
 apiVersion: 2, id: '${consumer}', version: '1.0.0', minPlatformToolsVersion: '0.0.0',
 title: 'Тест общих фактов', description:'Тест', documentation:'Тест', changes:'Тест',
 area:'forms', category:'reliability', defaultEnabled:true, defaultSeverity:'error',
 sourceKinds:['form'], requires:['analyzeForm'], options:{mode:{type:'string',default:'mixed'}},
 async check(ctx) {
  const mode = ctx.settings.options.mode;
  if (mode === 'zero') {
   for (const key of ['names','methodNames','contexts','bindings','accessModes','compatibilities']) {
    const part = (await ctx.analyzeForm({select:[{section,filter:{[key]:[]}}]})).parts[0];
    assert.deepEqual(part.records, []);
   }
   return [];
  }
  if (mode === 'legacy') {
   const result = await ctx.analyzeForm();
   assert.deepEqual(result.parts.map(p => p.section), ['items','attributes','commands','parameters','events','formProperties','bindings','dataPaths']);
   return [];
  }
  const result = await ctx.analyzeForm({select:[
   {section:'bindings'},
   {section,filter:{names:['параметрывыбора'],methodNames:['Проверка'],contexts:['server'],compatibilities:['incompatible']}},
   {section,filter:{names:['Параметры'],contexts:['server'],bindings:['platform-property'],accessModes:['read-only']}},
   {section,filter:{names:['МодифицированностьТест'],bindings:['form-attribute'],compatibilities:['compatible']}},
   {section,filter:{bindings:['form-attribute'],compatibilities:['incompatible'],contexts:['server']}},
  ]});
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result.parts.map(p=>p.section), ['bindings',section,section,section,section]);
  const [,bad,ro,attr,conflicts] = result.parts;
  assert.deepEqual(bad.records.map(f=>[f.name,f.actualType,f.expectedTypes[0],f.compatibility]),
   [['ПараметрыВыбора','Array','FixedStructure','incompatible']]);
  assert.equal(bad.coverage.complete,false,'Отфильтрованный неопределённый тип не делает coverage полным');
  assert.deepEqual(ro.records.map(f=>[f.name,f.access]), [['Параметры','read-only']]);
  assert.deepEqual(attr.records.map(f=>[f.name,f.binding,f.compatibility]), [['МодифицированностьТест','form-attribute','compatible']]);
  assert.deepEqual(conflicts.records, []);
  assert.equal(conflicts.coverage.complete, false, 'Неизвестные RHS у реквизитов не исчезают из coverage');
  return [];
 }
};
`, 'utf8');
	const loader = new WorkerRules();
	const settings = { ...effective, area: 'forms' as const, category: 'reliability' as const, severity: 'error' as const };
	const configCache = createConfigurationCache();
	let sequence = 0;
	return {
		moduleUri, script, loader,
		async setCompatibility(mode: string) {
			reads.mode = mode;
			const cfg = await write('Configuration', 'Configuration', 1, '<Document>Order</Document>', '<CompatibilityMode>' + mode + '</CompatibilityMode>');
			reads.fileChanged(cfg, false);
			e.store.invalidateUri(fileUri(cfg));
		},
		async writeModule(text?: string) {
			if (text === undefined) { await fs.rm(path.join(e.dir, moduleRelative), { force: true }); }
			else { await e.write(moduleRelative, text); }
			e.store.invalidateUri(moduleUri);
		},
		async run(mode: 'builtin' | 'mixed' | 'zero' | 'legacy') {
			const target = await getTarget(), calls: { rule: string; kind: string; names: string[]; wire: string; sections: string[] }[] = [];
			const builtinRef: Ref = { id: builtin, kind: 'builtin', definitionRevision: 1, settings };
			const testRef: Ref = { id: consumer, kind: 'module', path: script, fingerprint: fingerprint(script),
				definitionRevision: 1, settings: { ...settings, options: { mode } } };
			const refs = mode === 'builtin' ? [builtinRef] : mode === 'mixed' ? [testRef, builtinRef] : [testRef];
			e.store.setRuleRevisions(e.project.key, Object.fromEntries(refs.map(r => [r.id, settings.revision])));
			const operation = {
				operationId: ++sequence, runId: 'context-' + sequence, projectKey: e.project.key, target,
				rules: refs.map(allowed), indices: refs.map((_, i) => i + 1),
				flags: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * (1 + refs.length)),
			};
			const host = new TargetSources(e.project, target, provider, uri => e.store.fileGeneration(uri), configCache);
			const data = new DataSession(operation, e.project, provider, configCache, uri => e.store.fileGeneration(uri), async () => {});
			try {
				let delivered: Payload | undefined;
				const prepared = await data.prepare({ type: 'prepare', operation, refs, hostIndices: [] }, loader, p => { delivered = structuredClone(p); });
				assert.deepEqual(prepared.excluded, []);
				assert.deepEqual(prepared.prefetched, []);
				assert.ok(delivered);
				assert.equal(delivered.task.prefetched.target, undefined);
				const pairs = await runTarget(delivered.task, refs, r => loader.load(r), token, () => token, async (id, request) => {
					const reply = structuredClone(await (dataRequest(target.sourceKind, request)
						? data.request(id, request) : host.request(request, token, token, id)));
					const selection = request.kind === 'readFormParts' ? request.selection.select : [];
					calls.push({ rule: id, kind: request.kind, sections: selection.map(part => part.section),
						names: selection.flatMap(part => 'names' in (part.filter ?? {}) ? (part.filter as {names?: readonly string[]}).names ?? [] : []),
						wire: JSON.stringify(reply) ?? '' });
					return reply;
				});
				const dataReceipt = await data.finish(pairs.map(usage));
				assert.deepEqual(dataReceipt.proofs.map(p => p.error), refs.map(() => undefined));
				// As in DataOperation.localPair, Data confirms its own inputs, while the
				// host TargetSources contributes related-file locations/versions separately.
				const receipt = { ...dataReceipt, proofs: await Promise.all(dataReceipt.proofs.map(async (proof, i) => {
					const local = { ...pairs[i], usedInputs: [], usedMetadataReads: undefined, usedQueryReads: undefined,
						usedRoleUris: undefined, usedCommonModuleFlags: undefined };
					const related = await host.dependencies(local, [], true);
					return { ...proof, dependencies: [...proof.dependencies, ...related] };
				})) };
				for (const [i, pair] of pairs.entries()) {
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					const proof = receipt.proofs[i];
					const ticket = withFacts({
						...e.store.ticket({
							runId: operation.runId, sequence, project: e.project, projectKey: e.project.key,
							ruleId: pair.ruleId, ruleDefinitionRevision: 1, area: settings.area, category: settings.category,
							severity: settings.severity, target, settingsRevision: settings.revision,
							sourceVersion: pair.sourceVersion, cancellation: token,
						}), dependencies: proof.dependencies,
					}, e.store);
					assert.equal(await e.store.commit(ticket, pair.issues), true);
				}
				return { pairs, receipt, calls };
			} finally { data.dispose(); }
		},
	};
}

suite('Task 100: общий form API, Data/Compute и актуальность встроенного правила', () => {
	test('A5: отборы, смешанные секции, факты/coverage и неявное чтение', async () => {
		const e = await environment(), reads = new CountingJava();
		try {
			const fixture = await setup(e, reads);
			await fixture.writeModule('&НаСервере\nПроцедура Проверка()\n'
				+ '    ПараметрыВыбора = Новый Массив;\n'
				+ '    ПараметрыВыбора = НеизвестнаяФункция();\n'
				+ '    Параметры = Новый Структура;\n'
				+ '    МодифицированностьТест = Истина;\n'
				+ '    МодифицированностьТест = НеизвестнаяФункция();\n'
				+ 'КонецПроцедуры\n&НаКлиенте\nПроцедура Клиентский()\nClientOnly = \"Текст\";\nКонецПроцедуры\n');
			const zero = await fixture.run('zero');
			assert.deepEqual(zero.calls, []);
			assert.equal(reads.formReads, 0);
			assert.equal(reads.configurationReads, 0);
			const mixed = await fixture.run('mixed');
			const formRequests = mixed.calls.filter(c => c.kind === 'readFormParts');
			assert.equal(formRequests.filter(c => c.rule === consumer).length, 1, 'один пакет со смешанными секциями');
			assert.equal(formRequests.filter(c => c.rule === builtin).length, 1);
			assert.ok(!formRequests.find(c => c.rule === consumer)!.names.includes('ClientOnly'), 'контекстный отбор выполняется до Data');
			assert.ok(formRequests.every(c => !c.wire.includes(marker) && !c.wire.includes(unrelated) &&
				!c.wire.includes('UnusedParameter')), 'лишний DTO не пересылается из Data');
			assert.equal(reads.formReads, 1);
			assert.equal(reads.configurationReads, 1);
			assert.equal(mixed.receipt.proofs.length, 2);
			for (const ruleId of [builtin, consumer]) {
				const proof = mixed.receipt.proofs.find(p => p.usage.ruleId === ruleId);
				assert.ok(proof?.dependencies.some(d => d.uri === fixture.moduleUri), ruleId);
			}
			const rule = mixed.pairs.find(p => p.ruleId === builtin)!;
			assert.deepEqual(rule.issues.map(issue => {
				assert.equal(issue.location.uri, fixture.moduleUri);
				const reason = issue.location.range.start.line === 2
					? /ФиксированнаяСтруктура.*Массив.*несовместимо/u : /Параметры.*только для чтения/u;
				assert.match(issue.message, reason);
				return issue.location.range.start.line;
			}), [2, 4]);
			const legacy = await fixture.run('legacy');
			assert.ok(legacy.calls.filter(c => c.kind === 'readFormParts').every(c => !c.sections.includes('contextAssignments')));
			assert.equal(reads.configurationReads, 1, 'по умолчанию нет новой семантики #100');
		} finally { reads.dispose(); await e.cleanup(); }
	});

	test('A6/A7: новый built-in один; отсутствующий/пустой модуль и обновление замечания в Store', async () => {
		const e = await environment(), reads = new CountingJava();
		try {
			const fixture = await setup(e, reads);
			for (const [name, text] of [
				['absent', undefined],
				['empty', ''],
				['no-context', '&НаСервереБезКонтекста\nПроцедура Проверка()\nПараметрыВыбора = Новый Массив;\nКонецПроцедуры\n'],
			] as const) {
				if (text !== undefined) { await fixture.writeModule(text); }
				const result = await fixture.run('builtin');
				assert.deepEqual(result.pairs[0].issues, [], name);
				assert.deepEqual(result.pairs[0].usedInputs, [], name);
				assert.equal(reads.formReads, 0, name);
				assert.equal(reads.configurationReads, 0, name);
				const dependency = result.receipt.proofs[0].dependencies.find(d => d.uri === fixture.moduleUri);
				assert.ok(dependency, name);
				if (text === undefined) { assert.equal(dependency.version, null, name); }
				else { assert.ok(typeof dependency.version === 'string' && dependency.version.length > 0, name); }
			}
			await fixture.writeModule(incident);
			const first = await fixture.run('builtin');
			assert.equal(first.pairs[0].issues.length, 1);
			const issue = first.pairs[0].issues[0];
			assert.equal(issue.location.uri, fixture.moduleUri);
			assert.equal(issue.location.range.start.line, 2);
			assert.equal(issue.location.range.start.character, 4);
			assert.equal(issue.location.range.end.character, 4 + 'ПараметрыВыбора'.length);
			assert.match(issue.message, /ФиксированнаяСтруктура/);
			assert.equal(e.store.getIssues().length, 1);
			await fixture.setCompatibility('Version8_3_5');
			assert.deepEqual((await fixture.run('builtin')).pairs[0].issues, []);
			assert.equal(e.store.getIssues().length, 0);
			await fixture.setCompatibility('DontUse');
			assert.equal((await fixture.run('builtin')).pairs[0].issues.length, 1);
			await fixture.writeModule(incident.replace('ПараметрыВыбора', 'МассивПараметровВыбора'));
			const corrected = await fixture.run('builtin');
			assert.deepEqual(corrected.pairs[0].issues, []);
			assert.equal(e.store.getIssues().length, 0);
			await fixture.writeModule(incident);
			assert.equal((await fixture.run('builtin')).pairs[0].issues.length, 1);
			await fixture.writeModule(undefined);
			assert.deepEqual((await fixture.run('builtin')).pairs[0].issues, []);
			assert.equal(e.store.getIssues().length, 0);
		} finally { reads.dispose(); await e.cleanup(); }
	});
});
