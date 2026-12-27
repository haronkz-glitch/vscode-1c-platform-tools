import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import type * as layout from '../../features/codeStyle/contracts/bslLayout';
import type * as author from '../../../docs/code-style-authoring/code-style';
import type { RuleDefinition, RuleContext, RuleContextMethod } from '../../features/codeStyle/contracts/rule';
import type { MetadataPropertiesSelection } from '../../features/codeStyle/contracts/metadata';
import type { MetadataProperties } from '../../features/codeStyle/contracts/targets';
import type { RuleCheckResult } from '../../features/codeStyle/contracts/diagnostics';
import { fixturePath } from '../fixtures/helpers/fixturePath';

type Assert<T extends true> = T;
type Same<A, B> = [A, B] extends [B, A] ? true : false;
type Context = author.RuleContext<author.RuleOptions>;

// npm run typecheck проверяет обе стороны перегрузок и модели всех методов.
export type AuthoringContract = [
	Assert<Same<keyof author.RuleDefinition, keyof RuleDefinition>>,
	Assert<Same<keyof Context, keyof RuleContext>>,
	Assert<Same<author.RuleContextMethod, RuleContextMethod>>,
	Assert<Same<Pick<Context, author.RuleContextMethod & keyof Context>,
		Pick<RuleContext, RuleContextMethod & keyof RuleContext>>>,
	Assert<Same<keyof Context['metadata'], keyof RuleContext['metadata']>>,
	Assert<Same<author.BslLayoutSelection, layout.BslLayoutSelection>>,
	Assert<Same<author.BslLayoutResult, layout.BslLayoutResult>>,
	Assert<Same<author.MetadataPropertiesSelection, MetadataPropertiesSelection>>,
	Assert<Same<author.MetadataProperties, MetadataProperties>>,
	Assert<Same<Context['metadata'], RuleContext['metadata']>>,
	Assert<RuleContext extends Context ? true : false>,
	Assert<Same<Omit<author.RuleDefinition<author.RuleOptions>, 'check'>, Omit<RuleDefinition, 'check'>>>,
	Assert<Same<author.RuleCheckResult, RuleCheckResult>>,
	Assert<Same<ReturnType<author.RuleDefinition['check']>, ReturnType<RuleDefinition['check']>>>,
];

const probe = `// @ts-check
/** @satisfies {import('./code-style').RuleOptions} */
const options = {
	flag: { type: 'boolean', default: false },
	length: { type: 'number', default: 80 },
	mode: { type: 'enum', default: 'a', choices: /** @type {const} */ (['a', 'b']) },
};
/** @param {import('./code-style').RuleContext<typeof options>} context */
const check = async (context) => {
	const values = context.settings.options;
	/** @type {typeof values.flag} */
	const flag = true;
	/** @type {typeof values.length} */
	const length = 100;
	length.toFixed();
	/** @type {typeof values.mode} */
	let mode = 'b';
	// @ts-expect-error значение вне choices
	mode = 'c';
	// @ts-expect-error неизвестный параметр
	values.missing;
	// @ts-expect-error опечатка в методе
	context.analyzeBLS();
	// @ts-expect-error старый вход удалён
	context.readBslMetadata('Catalog', 'Example');
	const owner = await context.metadata.owner();
	const goods = await context.metadata.properties('Catalog.Товары', { select: ['catalog.codeLength', 'catalog.codeType'] });
	if (goods.status === 'ready') {
		goods.properties?.catalog?.codeLength?.toString();
		goods.properties?.catalog?.codeType?.toLowerCase();
	}
	await context.metadata.properties('Subsystem.Продажи', { select: ['scalars.UseOneCommand', 'scalars.IncludeHelpInContents'] });
	// @ts-expect-error нет адресного доступа к произвольному полю
	await context.metadata.properties('Catalog.Товары', { select: ['catalog.owners'] });
	const composed = await context.metadata.list('Catalog', { view: 'composed' });
	if (composed.status === 'ready') {
		for (const catalog of composed.objects) {
			catalog.provenance?.sources.map(source => source.sourceKey);
			await context.metadata.properties({ ...catalog, view: 'local' });
			await context.metadata.members({ ...catalog, view: 'local' }, { select: 'names' });
		}
	}
	// @ts-expect-error состав исходников не гарантирует активность расширений в базе
	await context.metadata.list('Catalog', { view: 'active' });
	if (owner.status === 'ready') {
		const presence = await context.metadata.members(owner.object, { select: 'presence', names: ['ИНН'] });
		if (presence.status === 'ready' && presence.fields.length) {
			presence.fields[0].alternatives[0].state.toLowerCase();
			// @ts-expect-error тип значения не запрошен
			presence.fields[0].alternatives[0].member;
		}
		const names = await context.metadata.members(owner.object, { select: 'names' });
		if (names.status === 'ready') {
			names.names.map(name => name.toLowerCase());
			// @ts-expect-error проекция имён не содержит состояний выбранных полей
			names.fields;
		}
		const types = await context.metadata.members(owner.object, { select: 'types', names: ['ИНН'] });
		if (types.status === 'ready') {
			for (const alternative of types.fields.flatMap(field => field.alternatives)) {
				if (alternative.member) { await context.metadata.resolveType(alternative.member.type); }
			}
		}
		// @ts-expect-error неизвестная проекция
		await context.metadata.members(owner.object, { select: 'all-names' });
		const members = await context.metadata.members(owner.object);
		if (members.status === 'ready' && members.members.length) {
			const first = await context.metadata.resolveType(members.members[0].type);
			if (first.status === 'ready') {
				const second = await context.metadata.resolveMember(first.type, 'Код');
				if (second.status === 'ready') {
					await context.metadata.members(second.member.type);
					// @ts-expect-error результат разрешения неизменяем
					second.member.present.push(second.member.present[0]);
				}
			}
		}
	}
	await context.metadata.resolveType({ object: { kind: 'Catalog', name: 'Example' }, representation: 'object' });
	await context.metadata.roleRights({ names: ['Read'] });
	const namesOnly = await context.analyzeQuerySemantics({ facts: ['nameProblems'] });
	if (namesOnly.status === 'ready') { namesOnly.packages[0].nameProblems.map(problem => problem.kind); }
	// @ts-expect-error неизвестный набор фактов
	await context.analyzeQuerySemantics({ facts: ['all'] });
	const flow = await context.analyzeBslFlow({section:'controlFlow', kinds:['if']});
	if (flow.status === 'ready' && flow.section === 'controlFlow') {
		flow.records.map(block => block.bodyOperatorCount.toFixed());
	}
	// @ts-expect-error неизвестный вид блока
	await context.analyzeBslFlow({section:'controlFlow', kinds:['switch']});
	const tails = await context.analyzeBslFlow({section:'branchTails'});
	if (tails.status === 'ready' && tails.section === 'branchTails') {
		for (const fact of tails.records) {
			fact.methodKey.toLowerCase();
			fact.keywordRange.start.line.toFixed();
			fact.operatorCount.toFixed();
			fact.branchRanges.map(range => range.end.character.toFixed());
			/** @type {boolean} */
			const exit = fact.hasExplicitExit;
		}
	}
	// @ts-expect-error порог задаёт скрипт, у секции нет параметров
	await context.analyzeBslFlow({section:'branchTails', minimumOperators:2});
	const ref = {sourceKey:'source', targetKey:'target', view: /** @type {const} */ ('local')};
	const storage = await context.metadata.storageStructure(ref, {dimensions:{names:['Склад'],fields:['position']}});
	if (storage.status === 'ready') {
		storage.properties?.dimensions?.map(dimension => dimension.position?.toFixed());
	}
	// @ts-expect-error неизвестное поле измерения
	await context.metadata.storageStructure(ref, {dimensions:{names:['Склад'],fields:['unknown']}});
	const form = await context.analyzeForm({select: [
		{section: 'items', fields: ['commandRef'], filter: {names: ['Отмена']}},
		{section: 'bindings', filter: {kinds: ['event']}},
	]});
	for (const part of form.parts) {
		if (part.section === 'attributes') {
			part.records.map(row => row.types?.types?.map(name => name.toLowerCase()));
		}
		if (part.section === 'bindings') {
			part.records.map(binding => binding.status.toLowerCase());
			// @ts-expect-error read-only результат
			part.records.pop();
		}
	}
	// @ts-expect-error в параметрах вызова формы синтаксический режим недоступен
	await context.analyzeForm({select:[{section:'callArguments', filter:{resolve:'syntax'}}]});
	// @ts-expect-error поле параметра не существует у команды
	await context.analyzeForm({select:[{section:'commands', fields:['keyParameter']}]});
	// @ts-expect-error формы не принимают произвольные предикаты
	await context.analyzeForm({select:[{section:'items', filter:{predicate:()=>true}}]});
	const roles = await context.metadata.list('Role');
	if (roles.status === 'ready') {
		await context.metadata.roleRights(roles.objects[0]);
		await context.metadata.properties(roles.objects[0]);
		await context.metadata.relations(roles.objects[0], 'documentPostingRegisters', 'incoming');
		if (!roles.complete) { roles.incomplete.key.toLowerCase(); }
	}
	await context.metadata.roleRights('Role.Example');
	// @ts-expect-error нет ключа цели
	await context.metadata.roleRights({ sourceKey: 'x' });
	// @ts-expect-error метод удалён
	context.readRoleRights();
	const rights = await context.metadata.roleRights();
	// @ts-expect-error обход доступен только после ready
	rights.effectiveRights('Delete');
	if (rights.status === 'ready') {
		for (const row of rights.effectiveRights('Delete')) {
			row.location.uri.toLowerCase();
			// @ts-expect-error значение может быть неизвестным
			/** @type {boolean} */ const granted = row.value;
		}
	}
	const related = await context.readRelated('file:///x', { optional: true });
	// @ts-expect-error файл может отсутствовать
	related.text;
	const calls = await context.analyzeBslCalls({ resolve: 'direct', filter: { loopKinds: ['while'] }, argumentIndexes: [0] });
	if (calls.status === 'ready') {
		calls.records.map(site => site.location.range);
		// @ts-expect-error read-only call fact array
		calls.records.pop();
	}
	// @ts-expect-error full source is not exposed by the calls API
	await context.analyzeBslCalls({ resolve: 'none', source: true });
	const blocks = await context.analyzeBslLayout({section:'blocks'});
	if (blocks.status === 'ready') {
		blocks.records.map(row => row.ordinaryCount);
		// @ts-expect-error immutable block children
		blocks.records[0].childIds.pop();
	}
	const queriesLayout = await context.analyzeBslLayout({section:'queries'});
	if (queriesLayout.status === 'ready') { queriesLayout.records.map(row => row.sourceCount); }
	// @ts-expect-error unsupported section
	await context.analyzeBslLayout({section:'all'});
	// @ts-expect-error no raw-output switch
	await context.analyzeBslLayout({section:'queries', raw:true});
	const naming = await context.analyzeBslNames({section:'variables', names:true, rhs:false});
	if (naming.status === 'ready' && naming.section === 'variables') {
		naming.declarations.map(d => d.kind);
		// @ts-expect-error readonly
		naming.assignments.pop();
	}
	await context.analyzeBslNames({section:'methods', kinds:['procedure'], regions:['private']});
	const words = await context.analyzeWords(['Загрузка']);
	if (words.status === 'ready') { words.records[0].partsOfSpeech.map(p => p.toLowerCase()); }
	// @ts-expect-error invalid section
	await context.analyzeBslNames({section:'all'});
	// @ts-expect-error unknown region
	await context.analyzeBslNames({section:'methods', regions:['unknown']});
	// @ts-expect-error required flags
	await context.analyzeBslNames({section:'variables', names:true});
	// @ts-expect-error invalid member
	await context.analyzeWords([123]);
	// @ts-expect-error обход модели удалён
	await context.analyzeBsl();
	// @ts-expect-error обход дерева удалён
	await context.analyzeQueries();
	// @ts-expect-error состояния препроцессора собираются в движке
	context.createBranchTracker();
	const spacing = await context.analyzeBslLayout({section:'bodySpacing'});
	if (spacing.status === 'ready') { spacing.records[0].boundaryText.toLowerCase(); }
	const methods = await context.analyzeBslLayout({section:'methods'});
	if (methods.status === 'ready') { methods.records[0].comment?.rows.map(row => row.text); }
	const alignment = await context.analyzeBslLayout({section:'alignment'});
	if (alignment.status === 'ready') { alignment.records[0].prefixColumn.toFixed(); }
	const accesses = await context.analyzeBslFlow({section:'memberAccesses'});
	if (accesses.status === 'ready') {
		accesses.records.map(row => row.receiverText);
		accesses.incomplete.map(reason => reason.code);
	}
	const sites = await context.analyzeBslCalls({resolve:'syntax', filter:{calleeNames:['Test']}});
	if (sites.status === 'ready') { sites.records[0].branchContexts.map(name => name.toLowerCase()); }
	// @ts-expect-error у синтаксических мест нет индексов аргументов
	await context.analyzeBslCalls({resolve:'syntax', filter:{calleeNames:[]}, argumentIndexes:[0]});
	// @ts-expect-error выборка Flow не принимает синтаксические места
	await context.analyzeBslFlow({section:'calls', calls:{resolve:'syntax', filter:{calleeNames:[]}}});
	const syntax = await context.analyzeQuerySyntax();
	if (syntax.status === 'ready') {
		syntax.packages[0].joinConditionSubqueries.map(range => range.start.line.toFixed());
		// @ts-expect-error неизменяемые имена
		syntax.packages[0].tempTableNames.pop();
	}
	const queries = await context.analyzeQuerySemantics({ metadata: true });
	if (queries.status === 'ready') {
		queries.packages[0].nameProblems.length;
		queries.packages[0].range.start.line.toFixed();
		// @ts-expect-error нет корня модели
		queries.model;
		// @ts-expect-error нет корня пакета
		queries.packages[0].package;
		for (const access of queries.packages[0].memberAccesses) {
			access.name.text.toLowerCase();
			access.coverage.present.map(value => value.member?.type.alternatives.map(type => type.name));
			await context.metadata.resolveType(access.allowedType);
			// @ts-expect-error факты неизменяемы
			access.allowedType.alternatives.length = 0;
		}
	}
};
/** @type {import('./code-style').RuleDefinition['check']} */
const noOptions = context => [];
`;

suite('Code Style: комплект автора', () => {
	test('JS и подсказки работают в отдельном каталоге без типов проекта', async function () {
		this.timeout(15000);
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-author-'));
		const root = fixturePath('..', '..', '..');
		const template = path.join(dir, 'template.js');
		const example = path.join(dir, 'probe.js');
		const service = ts.createLanguageService({
			...ts.sys,
			useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
			getCurrentDirectory: () => dir,
			getCompilationSettings: () => ({
				allowJs: true, checkJs: true, noEmit: true, strict: true,
				target: ts.ScriptTarget.ES2022, lib: ['lib.es2022.d.ts'], types: [],
			}),
			getDefaultLibFileName: options => path.join(root, 'node_modules/typescript/lib', ts.getDefaultLibFileName(options)),
			getScriptFileNames: () => [template, example],
			getScriptVersion: () => '1',
			getScriptSnapshot: file => {
				const text = ts.sys.readFile(file);
				return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
			},
		});
		try {
			for (const file of ['template.js', 'code-style.d.ts']) {
				await fs.copyFile(path.join(root, 'docs/code-style-authoring', file), path.join(dir, file));
			}
			await fs.writeFile(example, probe);
			const diagnostics = ts.getPreEmitDiagnostics(service.getProgram()!);
			assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
			const text = await fs.readFile(template, 'utf8');
			const completions = service.getCompletionsAtPosition(template, text.indexOf('analyzeBslLayout('), {});
			const names = completions?.entries.map(entry => entry.name);
			for (const name of ['analyzeBslLayout', 'analyzeBslFlow', 'analyzeBslCalls', 'analyzeQuerySyntax']) {
				assert.ok(names?.includes(name), name);
			}
			for (const name of ['analyzeBsl', 'createBranchTracker', 'analyzeQueries']) {
				assert.ok(!names?.includes(name), name);
			}
			const options = service.getCompletionsAtPosition(example, probe.indexOf('missing'), {});
			assert.deepEqual(options?.entries.map(entry => entry.name).sort(), ['flag', 'length', 'mode']);
		} finally {
			service.dispose();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
