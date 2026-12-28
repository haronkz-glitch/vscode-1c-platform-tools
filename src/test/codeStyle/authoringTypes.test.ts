import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import type * as api from '../../features/codeStyle';
import type * as author from '../../../docs/code-style-authoring/code-style';
import { RULE_CONTEXT_METHODS, type RuleDefinition, type RuleContext, type RuleContextMethod } from '../../features/codeStyle/contracts/rule';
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
	Assert<Same<Context['bsl'], RuleContext['bsl']>>,
	Assert<Same<Context['sdbl'], RuleContext['sdbl']>>,
	Assert<Same<author.BslApi, api.BslApi>>,
	Assert<Same<author.SdblApi, api.SdblApi>>,
	Assert<Same<author.BslTokensSelection, api.BslTokensSelection>>,
	Assert<Same<author.BslTokensResult, api.BslTokensResult>>,
	Assert<Same<author.BslToken, api.BslToken>>,
	Assert<Same<author.BslBodiesSelection, api.BslBodiesSelection>>,
	Assert<Same<author.BslBodiesResult, api.BslBodiesResult>>,
	Assert<Same<author.BslBodyRecord, api.BslBodyRecord>>,
	Assert<Same<author.BslBody, api.BslBody>>,
	Assert<Same<author.BslStatement, api.BslStatement>>,
	Assert<Same<author.BslStatementsResult, api.BslStatementsResult>>,
	Assert<Same<author.BslBlocksResult, api.BslBlocksResult>>,
	Assert<Same<author.BslAlignmentResult, api.BslAlignmentResult>>,
	Assert<Same<author.BslVariablesResult, api.BslVariablesResult>>,
	Assert<Same<author.BslCallSitesSelection, api.BslCallSitesSelection>>,
	Assert<Same<author.BslCallSitesResult, api.BslCallSitesResult>>,
	Assert<Same<author.BslCallsSelection, api.BslCallsSelection>>,
	Assert<Same<author.BslCallsResult, api.BslCallsResult>>,
	Assert<Same<author.BslFlowCallsResult, api.BslFlowCallsResult>>,
	Assert<Same<author.BslFlowSelection, api.BslFlowSelection>>,
	Assert<Same<author.BslFlowResult, api.BslFlowResult>>,
	Assert<Same<author.BslMemberAccessesSelection, api.BslMemberAccessesSelection>>,
	Assert<Same<author.BslMemberAccessesResult, api.BslMemberAccessesResult>>,
	Assert<Same<author.BslReceiverAlternative, api.BslReceiverAlternative>>,
	Assert<Same<author.QueryPackagesSelection, api.QueryPackagesSelection>>,
	Assert<Same<author.QueryPackagesResult, api.QueryPackagesResult>>,
	Assert<Same<author.QueryPackageRecord, api.QueryPackageRecord>>,
	Assert<Same<author.QueryInstruction, api.QueryInstruction>>,
	Assert<Same<author.QuerySelect, api.QuerySelect>>,
	Assert<Same<author.QueryBranch, api.QueryBranch>>,
	Assert<Same<author.QuerySource, api.QuerySource>>,
	Assert<Same<author.QueryExpression, api.QueryExpression>>,
	Assert<Same<author.QueryPackageFacts, api.QueryPackageFacts>>,
	Assert<Same<author.QueryScope, api.QueryScope>>,
	Assert<Same<author.MetadataPropertiesSelection, MetadataPropertiesSelection>>,
	Assert<Same<author.MetadataProperties, MetadataProperties>>,
	Assert<Same<Context['metadata'], RuleContext['metadata']>>,
	Assert<RuleContext extends Context ? true : false>,
	Assert<Same<Omit<author.RuleDefinition<author.RuleOptions>, 'check'>, Omit<RuleDefinition, 'check'>>>,
	Assert<Same<author.RuleCheckResult, RuleCheckResult>>,
	Assert<Same<ReturnType<author.RuleDefinition['check']>, ReturnType<RuleDefinition['check']>>>,
];

async function checkBslTypes({ bsl }: Context, calls: author.BslCallsSelection, flow: author.BslFlowSelection) {
	const syntax = { resolve: 'syntax', filter: { calleeNames: ['Ф'] } } as const;
	await bsl.callSites({ filter: syntax.filter });
	// @ts-expect-error старый режим запрещён и через переменную
	await bsl.callSites(syntax);
	// @ts-expect-error синтаксические места выделены в callSites
	await bsl.calls(syntax);
	const local = { resolve: 'none', argumentIndexes: 'all' } as const;
	const plain = await bsl.calls(local);
	if (plain.status === 'ready') {
		plain.records[0].arguments?.[0].index.toFixed();
		// @ts-expect-error без flow нет сведений об операторе
		plain.records[0].statement;
	}
	// @ts-expect-error известны только при разрешении маршрута
	await bsl.calls({ ...local, filter: { transfers: ['same-side'] } });
	// @ts-expect-error вид получателя требует direct
	await bsl.calls({ ...local, filter: { calleeKinds: ['commonModule'] } });
	// @ts-expect-error не запрашиваем экспорт при none
	await bsl.calls({ ...local, providerExports: [] });
	// @ts-expect-error условный экспорт требует direct
	await bsl.calls({ ...local, includeSimpleConditionalExports: true });
	// @ts-expect-error flow доступен только при direct
	await bsl.calls({ ...local, flow: {} });
	const direct = { resolve: 'direct', filter: { transfers: ['same-side'] } } as const;
	const assignmentRun = { minLength: 2, referenceArgumentIndex: 0 };
	const selected = await bsl.calls({ ...direct, argumentIndexes: 'all', flow: { assignmentRun } });
	if (selected.status === 'ready') {
		selected.records[0].statement?.methodKey.toLowerCase();
		const literal = selected.records[0].flowArguments?.[0].literal;
		const defaultValue = selected.providers[0].exports[0].parameters?.[0].defaultValue;
		if (literal?.kind === 'string') {
			// @ts-expect-error вид литерала неизменяем
			literal.kind = 'string';
			// @ts-expect-error значение литерала неизменяемо
			literal.value = '';
		}
		if (defaultValue?.kind === 'boolean') {
			// @ts-expect-error вид значения по умолчанию неизменяем
			defaultValue.kind = 'boolean';
			// @ts-expect-error значение по умолчанию неизменяемо
			defaultValue.value = false;
		}
	}
	const withLiteral = { ...assignmentRun, literalStringArgumentIndex: 1, minDistinctLiteralValues: 2 };
	await bsl.calls({ ...direct, argumentIndexes: [0, 1], flow: { assignmentRun: withLiteral } });
	await bsl.calls({ ...direct, flow: { assignmentRun: { minLength: 2 } } });
	// @ts-expect-error индекс ссылки требует argumentIndexes
	await bsl.calls({ ...direct, flow: { assignmentRun } });
	// @ts-expect-error индекс литерала требует argumentIndexes
	await bsl.calls({ ...direct, flow: { assignmentRun: { minLength: 2, literalStringArgumentIndex: 1 } } });
	// @ts-expect-error для сравнения значений нужен индекс строкового литерала
	await bsl.calls({ ...direct, argumentIndexes: 'all', flow: { assignmentRun: { ...assignmentRun, minDistinctLiteralValues: 2 } } });
	// @ts-expect-error длина серии обязательна
	await bsl.calls({ ...direct, flow: { assignmentRun: {} } });
	const anyCalls = await bsl.calls(calls);
	if (anyCalls.status === 'ready') {
		anyCalls.records[0].callee.text;
		// @ts-expect-error переменная не гарантирует выборку flow
		anyCalls.records[0].flowArguments;
	}
	const anyFlow = await bsl.flow(flow);
	if (anyFlow.status === 'ready' && anyFlow.section === 'mutations') { anyFlow.records[0].operation; }
	// @ts-expect-error секция вынесена в calls
	await bsl.flow({ section: 'calls' });
	// @ts-expect-error обращения доступны через memberAccesses
	await bsl.flow({ section: 'memberAccesses' });
	const filter = { access: ['read'] } as const;
	const oldSection = { filter, section: 'memberAccesses' } as const;
	const oldSelect = { filter, select: ['name'] } as const;
	await bsl.memberAccesses({ filter });
	// @ts-expect-error снятый ключ section
	await bsl.memberAccesses(oldSection);
	// @ts-expect-error снятый ключ select
	await bsl.memberAccesses(oldSelect);
}
void checkBslTypes;

async function checkQueryTypes({ sdbl: { packages } }: Context, options: author.QueryPackagesSelection,
	semantics: author.QuerySemanticOptions, facts: readonly author.QuerySemanticFact[], x: 'selects' | 'nameProblems',
	tuple: readonly ['selects'] | readonly ['nameProblems']) {
	const include = { layout: true, summary: true, semantics: { facts: ['selects', x] } } as const;
	const filter = { hasLayout: true, instructionKinds: ['destroy'] } as const;
	const selected = await packages({ include, filter });
	if (selected.status === 'ready') {
		const pkg = selected.packages[0];
		pkg.layout.statementRange.start.line.toFixed();
		pkg.summary.sourceCount.toFixed();
		pkg.semantics.selects.length;
		// @ts-expect-error вторая позиция может дублировать selects
		pkg.semantics.nameProblems.length;
		// @ts-expect-error исходный индекс неизменяем
		pkg.instructions[0].instructionIndex = 0;
	}
	const base = await packages({ include: { layout: true, semantics: { facts: [] } } });
	if (base.status === 'ready') {
		base.packages[0].semantics.scopes.length;
		// @ts-expect-error без hasLayout у пакета может не быть оформления
		base.packages[0].layout.comments;
		// @ts-expect-error пустой кортеж не запрашивает дополнительные факты
		base.packages[0].semantics.selects.length;
	}
	const dynamic = await packages(options);
	if (dynamic.status === 'ready') {
		// @ts-expect-error переменная общего типа не гарантирует сводку
		dynamic.packages[0].summary.sourceCount;
		// @ts-expect-error семантика могла не запрашиваться
		dynamic.packages[0].semantics.tempTables;
	}
	const one = await packages({ include: { semantics: { facts: [x] } } });
	if (one.status === 'ready') {
		one.packages[0].semantics.tempTables.length;
		// @ts-expect-error конкретное имя в одной позиции неизвестно
		one.packages[0].semantics.selects.length;
	}
	const possible = await packages({ include: { semantics: { facts: tuple } } });
	if (possible.status === 'ready') {
		possible satisfies author.QueryPackagesResult<{ include: { semantics: { facts: readonly ['selects'] } } }>
			| author.QueryPackagesResult<{ include: { semantics: { facts: readonly ['nameProblems'] } } }>;
		// @ts-expect-error из двух кортежей выбран один
		possible.packages[0].semantics.selects.length;
	}
	const list = await packages({ include: { semantics: { facts } } });
	if (list.status === 'ready') {
		// @ts-expect-error массив может оказаться пустым
		list.packages[0].semantics.nameProblems.length;
	}
	const variable = await packages({ include: { semantics } });
	if (variable.status === 'ready') {
		variable.packages[0].semantics.scopes.length;
		// @ts-expect-error общий вариант не гарантирует полное разрешение
		variable.packages[0].semantics.memberAccesses.length;
	}
	const both = { metadata: true, facts: ['selects'] } as const;
	// @ts-expect-error нельзя сочетать адресные факты и полное разрешение
	await packages({ include: { semantics: both } });
	// @ts-expect-error обязательны metadata или facts
	await packages({ include: { semantics: {} } });
	// @ts-expect-error дополнительный аргумент недопустим
	await packages(options, options);
}
void checkQueryTypes;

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
	const namesOnly = await context.sdbl.packages({ include: { semantics: { facts: ['nameProblems'] } } });
	if (namesOnly.status === 'ready') {
		namesOnly.nameResolutionVersion.toFixed();
		namesOnly.packages[0].semantics.nameProblems.map(problem => problem.kind);
	}
	// @ts-expect-error неизвестный набор фактов
	await context.sdbl.packages({ include: { semantics: { facts: ['all'] } } });
	const flow = await context.bsl.flow({ section: 'controlFlow', filter: { kinds: ['if'] } });
	if (flow.status === 'ready') {
		flow.records.map(block => block.bodyOperatorCount.toFixed());
	}
	// @ts-expect-error неизвестный вид блока
	await context.bsl.flow({ section: 'controlFlow', filter: { kinds: ['switch'] } });
	const tails = await context.bsl.flow({ section: 'branchTails' });
	if (tails.status === 'ready') {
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
	await context.bsl.flow({ section: 'branchTails', minimumOperators: 2 });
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
	const calls = await context.bsl.calls({ resolve: 'direct', filter: { loopKinds: ['while'] }, argumentIndexes: [0] });
	if (calls.status === 'ready') {
		calls.records.map(site => site.location.range);
		// @ts-expect-error read-only call fact array
		calls.records.pop();
	}
	// @ts-expect-error full source is not exposed by the calls API
	await context.bsl.calls({ resolve: 'none', source: true });
	const blocks = await context.bsl.blocks();
	if (blocks.status === 'ready') {
		blocks.records.map(row => row.ordinaryCount);
		// @ts-expect-error immutable block children
		blocks.records[0].childIds.pop();
	}
	// @ts-expect-error неизвестная секция
	await context.bsl.flow({ section: 'all' });
	// @ts-expect-error нет переключателя выдачи модели
	await context.sdbl.packages({ raw: true });
	const naming = await context.bsl.variables({ rhs: false });
	if (naming.status === 'ready') {
		naming.declarations.map(d => d.kind);
		// @ts-expect-error readonly
		naming.assignments.pop();
	}
	const words = await context.analyzeWords(['Загрузка']);
	if (words.status === 'ready') { words.records[0].partsOfSpeech.map(p => p.toLowerCase()); }
	// @ts-expect-error неизвестная область
	await context.bsl.bodies({ filter: { regions: ['unknown'] } });
	// @ts-expect-error значение флага должно быть логическим
	await context.bsl.variables({ names: 1 });
	// @ts-expect-error invalid member
	await context.analyzeWords([123]);
	// @ts-expect-error обход модели удалён
	await context.analyzeBsl();
	// @ts-expect-error обход дерева удалён
	await context.analyzeQueries();
	// @ts-expect-error фабрика перенесена в bsl
	context.createBranchTracker(3, () => undefined);
	// @ts-expect-error прежний плоский вход #124
	await context.analyzeBslLayout({ section: 'methods' });
	// @ts-expect-error прежний плоский вход #124
	await context.analyzeQuerySyntax();
	const branch = context.bsl.createBranchTracker(3, name => name === 'webclient' ? [1, 2] : undefined);
	const tokens = await context.bsl.tokens();
	if (tokens.status === 'ready') {
		for (const token of tokens.tokens) {
			if (token.kind === 'preprocessor') { branch(token).toFixed(); }
			if (token.kind !== 'comment') { token.codeIndex.toFixed(); }
		}
	}
	const methods = await context.bsl.bodies({
		filter: { kinds: ['procedure'], regions: ['private'] }, include: { layout: true, naming: true },
	});
	if (methods.status === 'ready') {
		for (const { body, layout, naming, spacing } of methods.records) {
			body.headerStart.range.start.line.toFixed();
			body.boundary.text.toLowerCase();
			if (body.kind === 'procedure') { body.name.text.toLowerCase(); }
			layout?.comment?.rows.map(row => row.text);
			naming?.firstWord?.toLowerCase();
			spacing?.nonBlankLines.toFixed();
			// @ts-expect-error тело неизменяемо
			body.inlineStart = false;
		}
	}
	const statements = await context.bsl.statements();
	if (statements.status === 'ready') {
		statements.methods.map(method => method.valid);
		statements.records.map(statement => statement.body.kind);
	}
	const alignment = await context.bsl.alignment();
	if (alignment.status === 'ready') { alignment.records[0].prefixColumn.toFixed(); }
	const accesses = await context.bsl.memberAccesses();
	if (accesses.status === 'ready') {
		for (const row of accesses.records) {
			row.receiverText.toLowerCase();
			for (const alternative of row.alternatives) {
				alternative.resolution?.present.map(p => p.member?.type.complete);
				const type = alternative.receiverType;
				if (type) { context.metadata.resolveMembers([{ type, name: row.name }]); }
			}
		}
		accesses.incomplete.map(reason => reason.code);
	}
	const sites = await context.bsl.callSites({ filter: { calleeNames: ['Test'] } });
	if (sites.status === 'ready') { sites.records[0].branchContexts.map(name => name.toLowerCase()); }
	// @ts-expect-error у синтаксических мест нет индексов аргументов
	await context.bsl.callSites({ filter: { calleeNames: [] }, argumentIndexes: [0] });
	const syntax = await context.sdbl.packages({ include: { summary: true, layout: true }, filter: { hasLayout: true } });
	if (syntax.status === 'ready') {
		const pkg = syntax.packages[0];
		pkg.summary.joinConditionSubqueries.map(range => range.start.line.toFixed());
		pkg.layout.statementAnchor.start.line.toFixed();
		for (const instruction of pkg.instructions) {
			instruction.instructionIndex.toFixed();
			if (instruction.kind === 'destroy') { instruction.name.range.start.line.toFixed(); }
			else { context.sdbl.unwrapGroups(instruction.first.fields[0].expression).kind; }
		}
		// @ts-expect-error неизменяемые имена
		pkg.summary.tempTableNames.pop();
	}
	const queries = await context.sdbl.packages({ include: { semantics: { metadata: true } } });
	if (queries.status === 'ready') {
		queries.packages[0].semantics.nameProblems.length;
		queries.packages[0].range.start.line.toFixed();
		// @ts-expect-error нет корня модели
		queries.model;
		// @ts-expect-error нет корня пакета
		queries.packages[0].semantics.package;
		for (const access of queries.packages[0].semantics.memberAccesses) {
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
			function completions(marker: string, file = example, source = probe) {
				const start = source.indexOf(marker);
				assert.ok(start >= 0 && start === source.lastIndexOf(marker), marker);
				const position = start + marker.lastIndexOf('.') + 1;
				const result = service.getCompletionsAtPosition(file, position, {});
				assert.ok(result, marker);
				return result.entries.map(entry => entry.name).sort();
			}
			const groups = ['bsl', 'sdbl', 'metadata'];
			assert.deepEqual(completions('context.bsl', template, text), [
				...groups, 'project', 'target', 'settings', 'sourceVersion', 'cancellation',
				...RULE_CONTEXT_METHODS.filter(name => !name.includes('.')),
			].sort());
			for (const [group, names] of [
				['bsl', completions('context.bsl.tokens', template, text)],
				['sdbl', completions('context.sdbl.unwrapGroups')],
				['metadata', completions('context.metadata.resolveMembers')],
			] as const) {
				const paths = RULE_CONTEXT_METHODS.filter(name => name.startsWith(group + '.'));
				const expected = paths.map(name => name.slice(group.length + 1));
				if (group === 'metadata') { expected.push('supportsRoleRightsObjectKinds'); }
				assert.deepEqual(names, expected.sort(), group);
			}
			for (const [marker, fields] of [
				['body.headerStart', ['headerEnd', 'boundary', 'inlineStart', 'parentIndex']],
				['alternative.receiverType', ['mode', 'state', 'resolution']],
				['pkg.instructions', ['packageIndex', 'summary', 'semantics', 'layout']],
				['instruction.first', ['target', 'unions', 'instructionIndex']],
			] as const) {
				const names = completions(marker);
				for (const field of fields) { assert.ok(names.includes(field), marker + ' → ' + field); }
			}
			assert.deepEqual(completions('values.missing'), ['flag', 'length', 'mode']);
		} finally {
			service.dispose();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
