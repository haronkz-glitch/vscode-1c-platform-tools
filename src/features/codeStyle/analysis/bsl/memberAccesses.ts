import { appendGroup } from './orderedGroups';
import { receiverAlternative, type ObjectValue } from './receiverAlternative';
import type { BslMemberAccess, BslReceiverAlternative } from '../../contracts/bslFlow';
import type { RangeDto, UncheckedReason } from '../../contracts/diagnostics';
import type { MetadataApi, MetadataResolvedMemberResult } from '../../contracts/metadata';
import type { MetadataIncomplete, MetadataValueType } from '../metadata/valueTypes';
import type { BslBodyKind, BslModel, BslModuleInfo, BslToken } from './types';

type Manager = { kind: string; ref: Set<string>; object: Set<string> };
type ObjectName = { kind: string; name: string };
type Variant = ObjectValue | (ObjectName & { mode: 'manager'; methods: Manager }) |
	{ mode: 'literal'; literal: string } | { mode: 'structure'; fields: Environment } |
	{ mode: 'unknown'; reasons?: readonly MetadataIncomplete[] };
type Values = Variant[] | undefined;
type Environment = Map<string, Values>;
type Clause = { kind: BslBodyKind; start: number; content: number; end: number };

//#region Типы значений и менеджеры
const managerKinds = [
	['Catalog', 'Catalogs', 'Справочники', 'code description', 'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['Document', 'Documents', 'Документы', 'number', 'CreateDocument СоздатьДокумент'],
	['ExchangePlan', 'ExchangePlans', 'ПланыОбмена', 'code description', 'CreateNode СоздатьУзел'],
	['ChartOfAccounts', 'ChartsOfAccounts', 'ПланыСчетов', 'code description', 'CreateAccount СоздатьСчет'],
	['ChartOfCharacteristicTypes', 'ChartsOfCharacteristicTypes', 'ПланыВидовХарактеристик', 'code description',
		'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['ChartOfCalculationTypes', 'ChartsOfCalculationTypes', 'ПланыВидовРасчета', 'code description',
		'CreateCalculationType СоздатьВидРасчета'],
	['BusinessProcess', 'BusinessProcesses', 'БизнесПроцессы', 'number', 'CreateBusinessProcess СоздатьБизнесПроцесс'],
	['Task', 'Tasks', 'Задачи', 'number description', 'CreateTask СоздатьЗадачу'],
];
const searchMethods: Record<string, string> = {
	code: 'FindByCode НайтиПоКоду',
	description: 'FindByDescription НайтиПоНаименованию',
	number: 'FindByNumber НайтиПоНомеру',
};
const managers = new Map<string, Manager>();
for (const [kind, en, ru, searches, create] of managerKinds) {
	const ref = new Set(['FindByAttribute НайтиПоРеквизиту GetRef ПолучитьСсылку EmptyRef ПустаяСсылка',
		...searches.split(' ').map(key => searchMethods[key])].join(' ').toLowerCase().split(' '));
	const manager = { kind, ref, object: new Set(create.toLowerCase().split(' ')) };
	managers.set(en.toLowerCase(), manager);
	managers.set(ru.toLowerCase(), manager);
}
const word = (token: BslToken) => token?.kind === 'word' && /^[\p{L}_]/u.test(token.text);
const keyOf = (token: BslToken) => token?.text.toLowerCase();
const validMemberName = (name: string) => /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name);
const filled = new Set(['значениезаполнено', 'valueisfilled']);
const each = new Set(['каждого', 'each']);
const earlyLoopExit = new Set(['прервать', 'break', 'продолжить', 'continue', 'перейти', 'goto']);
const literal = (token: BslToken) => token?.kind === 'string' && /^"(?:[^"]|"")*"$/u.test(token.text)
	? token.text.slice(1, -1).replaceAll('""', '"') : undefined;

function sameVariant(value: Variant, other: Variant) {
	if (value.mode === 'literal') { return other.mode === 'literal' && value.literal === other.literal; }
	if (value.mode === 'structure') { return other.mode === 'structure' && value.fields === other.fields; }
	if (value.mode === 'unknown') {
		return other.mode === 'unknown' && (value.reasons === other.reasons || !!value.reasons && !!other.reasons &&
			value.reasons.length === other.reasons.length && value.reasons.every(reason => other.reasons?.some(otherReason => reason.key === otherReason.key)));
	}
	if (value.mode !== other.mode || value.kind !== other.kind || value.name !== other.name) { return false; }
	if (value.mode === 'manager' || other.mode === 'manager') { return true; }
	return value.section === other.section && value.object?.sourceKey === other.object?.sourceKey &&
		value.object?.targetKey === other.object?.targetKey;
}

function merge(values: Values[]): Values {
	if (!values.length) { return undefined; }
	const merged: Variant[] = [];
	for (const variants of values) {
		for (const value of variants ?? [{ mode: 'unknown' }]) {
			if (!merged.some(other => sameVariant(value, other))) { merged.push(value); }
		}
	}
	return merged.some(value => value.mode !== 'unknown' || value.reasons?.length) ? merged : undefined;
}

function join(target: Environment, branches: Environment[]) {
	for (const name of new Set(branches.flatMap(branch => [...branch.keys()]))) {
		target.set(name, merge(branches.map(branch => branch.get(name))));
	}
}

function clearStructures(environment: Environment) {
	for (const [name, values] of environment) {
		if (values?.some(value => value.mode === 'structure')) { environment.set(name, undefined); }
	}
}
//#endregion

//#region Границы выражений и ветвей
function lowerBound(events: { position: number }[], start: number) {
	let low = 0;
	let high = events.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (events[middle].position < start) { low = middle + 1; }
		else { high = middle; }
	}
	return low;
}

export function memberAccessIndex(model: BslModel, checkCancellation: () => void) {
	const { bodies, codeTokens } = model;
	const indices = new Map<BslToken, number | undefined>();
	const groups = new Map<number, Clause[]>();
	const directives: Clause[][] = [];
	const close = new Map<number, number>();
	const stack: [number, string][] = [];
	let writes: { position: number; name?: string }[] | undefined;
	let exits: { position: number }[] | undefined;

	for (const body of bodies) {
		checkCancellation();
		if (!writes && (body.kind === 'for' || body.kind === 'while' || body.kind === 'try')) {
			writes = [];
			exits = [];
		}
		indices.set(body.headerStart, undefined);
		indices.set(body.headerEnd, undefined);
		indices.set(body.boundary, undefined);
	}
	for (let index = 0; index < codeTokens.length; index++) {
		checkCancellation();
		const token = codeTokens[index];
		if (writes && exits) {
			if (token.keyword === 'for' && each.has(keyOf(codeTokens[index + 1])) && word(codeTokens[index + 2])) {
				writes.push({ position: index, name: keyOf(codeTokens[index + 2]) });
			}
			if (word(token)) {
				const previous = codeTokens[index - 1]?.text;
				const next = codeTokens[index + 1]?.text;
				const name = keyOf(token);
				if (next === '=' && previous !== '.' || ['(', ','].includes(previous) && [')', ','].includes(next)) {
					writes.push({ position: index, name });
				}
				if (next === '(' && !filled.has(name)) { writes.push({ position: index }); }
				if (earlyLoopExit.has(name) && previous !== '.') { exits.push({ position: index }); }
			}
		}
		if (indices.has(token)) { indices.set(token, index); }
		if (token.text === '(' || token.text === '[') { stack.push([index, token.text === '(' ? ')' : ']']); }
		if (token.text === ')' || token.text === ']') {
			const open = stack.pop();
			if (open?.[1] === token.text) { close.set(open[0], index); }
		}
		if (token.kind !== 'preprocessor') { continue; }
		const directive = /^#\s*(\p{L}+)/u.exec(keyOf(token))?.[1];
		switch (directive) {
			case 'если': case 'if':
				directives.push([{ kind: 'if', start: index, content: index + 1, end: 0 }]);
				break;
			case 'иначеесли': case 'elsif': case 'иначе': case 'else': {
				const clauses = directives.at(-1);
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				clauses.push({ kind: directive === 'else' || directive === 'иначе' ? 'else' : 'elsif',
					start: index, content: index + 1, end: 0 });
				break;
			}
			case 'конецесли': case 'endif': {
				const clauses = directives.pop();
				if (!clauses) { break; }
				clauses[clauses.length - 1].end = index;
				groups.set(clauses[0].start, clauses);
				break;
			}
		}
	}

	function indexOf(token: BslToken) {
		const index = indices.get(token);
		if (index === undefined) { throw new Error('Граница блока отсутствует в токенах BSL.'); }
		return index;
	}

	for (const body of bodies) {
		checkCancellation();
		const first = bodies[body.constructIndex];
		const groupStart = indexOf(first.headerStart);
		const clauses = groups.get(groupStart) ?? [];
		clauses.push({
			kind: body.kind, start: first === body ? groupStart : indexOf(body.headerStart),
			content: indexOf(body.headerEnd) + 1, end: indexOf(body.boundary),
		});
		groups.set(groupStart, clauses);
	}
	return { model, groups, close, writes, exits };
}

function positionRange(first: BslToken, last: BslToken) {
	const start = first.range.start;
	const end = last.range.end;
	return first === last && first.kind === 'string' ? {
		start: { ...start, character: start.character + 1 },
		end: { ...end, character: end.character - 1 },
	} : { start, end };
}

//#endregion

export type MemberAccessIndex = ReturnType<typeof memberAccessIndex>;

export interface MemberPosition {
	readonly position: number;
	readonly start: number;
	readonly receiverEnd: number;
	readonly range: RangeDto;
	readonly name: string;
	readonly access: BslMemberAccess['access'];
	readonly alternatives: readonly BslReceiverAlternative[];
	record?: BslMemberAccess;
}

export async function memberAccesses(index: MemberAccessIndex, module: BslModuleInfo, metadata: Readonly<MetadataApi>,
	checkCancellation: () => void) {
	const { model: { codeTokens: tokens }, groups, close, writes, exits } = index;
	const positions: MemberPosition[] = [];
	const byName = new Map<string, MemberPosition[]>();
	const byAccess = new Map<BslMemberAccess['access'], MemberPosition[]>();
	const unchecked = new Map<string, UncheckedReason>();
	function unavailable(reason: MetadataIncomplete | undefined, fallback: string) {
		const code = reason?.key.split(':', 1)[0] ?? 'metadata-member-unknown';
		unchecked.set(code, { code, reason: reason?.reason ?? fallback });
	}
	checkCancellation();
	const owner = module.kind === 'other' ? await metadata.owner() : undefined;
	checkCancellation();
	const objectModule = owner?.status === 'ready' && (!owner.moduleKind || owner.moduleKind === 'object');
	if (objectModule && !owner.complete) { unavailable(owner.incomplete, 'Действующий владелец модуля не подтверждён.'); }
	const thisObject: ObjectValue | undefined = objectModule ?
		{ kind: owner.object.kind, name: owner.object.name, object: owner.object, mode: 'object' } : undefined;

	//#region Метаданные и обращения
	async function fieldValues(type: MetadataValueType, rowType?: MetadataValueType): Promise<Values> {
		const values: Variant[] = [];
		for (const alternative of type.alternatives) {
			const { object, kind, section } = alternative;
			const mode = kind === 'reference' ? 'ref' : kind === 'table' ? 'section' : kind === 'object' || kind === 'row' ? kind : undefined;
			if (!object || !mode) {
				if (!values.some(value => value.mode === 'unknown')) { values.push({ mode: 'unknown' }); }
				continue;
			}
			const result = type.single ? undefined : await metadata.resolveType(type, { alternative: alternative.key });
			const narrowed = type.single ? type : result?.status === 'ready' ? result.type : undefined;
			values.push({ kind: object.kind, name: object.name, object, mode, section, type: narrowed, rowType });
		}
		if (!type.complete) {
			values.push({ mode: 'unknown', reasons: type.incomplete });
		}
		return values.length ? values : undefined;
	}

	async function resolvedType(value: ObjectValue): Promise<{
		type?: MetadataValueType; missing?: MetadataIncomplete;
	}> {
		if (value.type) { return { type: value.type }; }
		if (value.mode !== 'ref' && value.mode !== 'object') { return {}; }
		const result = await metadata.resolveType({
			object: value.object ?? { kind: value.kind, name: value.name },
			representation: value.mode === 'ref' ? 'reference' : 'object',
		});
		checkCancellation();
		if (result.status === 'ready' && result.complete) { return { type: result.type }; }
		const reason = result.status === 'skipped' ? result.reason : 'Объект, обозначенный типом, не подтверждён.';
		const missing = result.status === 'ready' ? result.incomplete : undefined;
		unavailable(missing, reason);
		return { type: result.status === 'ready' ? result.type : undefined,
			missing: missing ?? { key: 'metadata-member-unknown', reason } };
	}

	async function metadataMember(value: ObjectValue, name: string) {
		if (!validMemberName(name)) { return undefined; }
		const { type, missing } = await resolvedType(value);
		if (!type || missing) { return undefined; }
		return acceptMemberResult(await metadata.resolveMember(type, name));
	}

	function acceptMemberResult(result: MetadataResolvedMemberResult) {
		checkCancellation();
		if (result.status !== 'ready' || !result.member.presenceComplete) {
			unavailable(result.status === 'ready' ? result.incomplete : undefined,
				result.status === 'skipped' ? result.reason : 'Доступность реквизита не подтверждена.');
			return undefined;
		}
		return result.member.present[0]?.member;
	}

	async function initial(token: BslToken, environment: Environment): Promise<Values> {
		const name = keyOf(token);
		if (environment.has(name)) { return environment.get(name); }
		if (!thisObject) { return undefined; }
		if (name === 'этотобъект' || name === 'thisobject') { return [thisObject]; }
		const member = await metadataMember(thisObject, name);
		return member && fieldValues(member.type, member.rowType);
	}

	async function member(values: Variant[], name: string) {
		function knownMembers() {
			if (!metadata.resolveMembers || !validMemberName(name)) { return undefined; }
			const items = [];
			for (const value of values) {
				if ((value.mode !== 'ref' && value.mode !== 'object' && value.mode !== 'row') || !value.type) { return undefined; }
				items.push({ type: value.type, name });
			}
			return metadata.resolveMembers(items);
		}
		const pending = knownMembers();
		async function resolveVariant(value: Variant, index: number): Promise<{ alternative: BslReceiverAlternative; next?: Values }> {
			const { mode } = value;
			if (mode === 'structure') {
				return { alternative: { mode, state: value.fields.has(name) ? 'present' : 'unknown' }, next: value.fields.get(name) };
			}
			if (mode === 'unknown') {
				for (const reason of value.reasons ?? []) { unavailable(reason, 'Состав типа не подтверждён.'); }
				return { alternative: { mode, state: 'unknown', ...(value.reasons?.length && { reasons: value.reasons }) } };
			}
			if (mode === 'literal') { return { alternative: { mode, state: 'not-applicable' } }; }
			if (mode === 'manager') {
				return { alternative: { mode, state: 'not-applicable', object: { kind: value.kind, name: value.name } } };
			}
			if (mode === 'section' || !validMemberName(name)) {
				return { alternative: receiverAlternative(value, value.type) };
			}
			const { type, missing } = pending ? { type: value.type, missing: undefined } : await resolvedType(value);
			const result = pending ? await pending[index] : type && !missing ? await metadata.resolveMember(type, name) : undefined;
			const member = result && acceptMemberResult(result);
			return { alternative: receiverAlternative(value, type, result, missing),
				next: member && await fieldValues(member.type, member.rowType) };
		}
		const results = await Promise.all(values.map(resolveVariant));
		return { alternatives: results.map(entry => entry.alternative), next: merge(results.map(entry => entry.next)) };
	}

	function rows(values: Values): Values {
		if (!values) { return undefined; }
		const result: Values = values.map(value => value.mode === 'section' ?
			{ ...value, mode: 'row', type: value.rowType } : value.mode === 'unknown' ? value : { mode: 'unknown' });
		return result.some(value => value.mode === 'row' || value.mode === 'unknown' && value.reasons?.length) ? result : undefined;
	}

	//#endregion

	//#region Выражения
	async function argumentsOf(open: number, end: number, environment: Environment, mayWrite = false): Promise<Values[]> {
		const args = [];
		const writable = [];
		let start = open + 1;
		for (let index = start; index <= end; index++) {
			checkCancellation();
			if (index === end || tokens[index].text === ',') {
				args.push(await expression(start, index, environment));
				if (mayWrite && index === start + 1 && word(tokens[start])) { writable.push(keyOf(tokens[start])); }
				start = index + 1;
			} else {
				index = close.get(index) ?? index;
			}
		}
		for (const name of writable) {
			if (environment.has(name)) { environment.set(name, undefined); }
		}
		if (mayWrite) {
			for (const name of globals) { environment.set(name, undefined); }
			if (args.some(arg => arg?.some(value => value.mode === 'structure'))) { clearStructures(environment); }
		}
		return args;
	}

	function stringName(values: Values) {
		if (!values || values[0]?.mode !== 'literal') { return undefined; }
		const first = values[0].literal;
		const key = first.toLowerCase();
		return values.every(value => value.mode === 'literal' && value.literal.toLowerCase() === key) ? first : undefined;
	}

	function structure(args: Values[]): Values {
		const names = stringName(args[0])?.split(',').map(name => name.trim().toLowerCase());
		return names && [{ mode: 'structure', fields: new Map(names.map((name, index) => [name, args[index + 1]])) }];
	}

	async function callResult(value: Variant, method: string): Promise<Values> {
		if (value.mode === 'manager') {
			const mode = value.methods.ref.has(method) ? 'ref' : value.methods.object.has(method) ? 'object' : undefined;
			return mode && [{ mode, kind: value.kind, name: value.name }];
		}
		if (method === 'получитьобъект' || method === 'getobject') {
			if (value.mode === 'unknown') { return [value]; }
			if (value.mode !== 'ref') { return undefined; }
			const { type, missing } = await resolvedType(value);
			const alternative = !missing && type?.alternatives[0];
			if (!alternative || !type) { return undefined; }
			const result = await metadata.resolveType(type, { alternative: alternative.key, representation: 'object' });
			return result.status === 'ready' ? fieldValues(result.type) : undefined;
		}
		return undefined;
	}

	async function chain(start: number, end: number, environment: Environment, write = false): Promise<{ values: Values; end: number }> {
		const token = tokens[start];
		const name = keyOf(token);
		const next = tokens[start + 1];
		const label = literal(token);
		let index = start + 1;
		let values: Values;
		const manager = managers.get(name);
		const groupEnd = token.text === '(' ? close.get(start) : undefined;
		const callEnd = next?.text === '(' ? close.get(index) : undefined;
		if (manager && next?.text === '.' && word(tokens[start + 2]) &&
			!environment.has(name) && !(thisObject && await metadataMember(thisObject, name))) {
			values = [{ mode: 'manager', kind: manager.kind, name: tokens[start + 2].text, methods: manager }];
			index = start + 3;
		} else if (label !== undefined) {
			values = [{ mode: 'literal', literal: label }];
		} else if (groupEnd !== undefined && groupEnd < end) {
			index = groupEnd + 1;
			values = await expression(start + 1, index - 1, environment);
		} else if ((name === 'новый' || name === 'new') && word(next)) {
			index = start + 2;
			const type = keyOf(next);
			const constructorEnd = close.get(index);
			if (constructorEnd !== undefined && constructorEnd < end && tokens[index].text === '(') {
				const args = await argumentsOf(index, constructorEnd, environment);
				index = constructorEnd + 1;
				if (type === 'структура' || type === 'structure') { values = structure(args); }
			}
		} else if ((word(token) || token.text === '?') && callEnd !== undefined && callEnd < end) {
			const args = await argumentsOf(index, callEnd, environment, token.text !== '?' && !filled.has(name));
			index = callEnd + 1;
			if (token.text === '?' && args.length === 3) { values = merge(args.slice(1)); }
		} else if (word(token)) {
			values = await initial(token, environment);
		}
		while (index < end) {
			checkCancellation();
			const receiverEnd = index;
			const operator = tokens[index].text;
			let range;
			let memberName;
			if (operator === '.' && word(tokens[index + 1]) && index + 1 < end) {
				const property = tokens[index + 1];
				range = property.range;
				memberName = property.text;
				index += 2;
				const methodEnd = tokens[index]?.text === '(' ? close.get(index) : undefined;
				if (methodEnd !== undefined && methodEnd < end) {
					const method = memberName.toLowerCase();
					const returned = merge(await Promise.all((values ?? []).map(value => callResult(value, method))));
					await argumentsOf(index, methodEnd, environment, !returned);
					if (values?.some(value => value.mode === 'structure')) { clearStructures(environment); }
					values = returned;
					index = methodEnd + 1;
					continue;
				}
			} else if (operator === '[') {
				const last = close.get(index);
				if (last === undefined || last >= end) { break; }
				const key = await expression(index + 1, last, environment);
				index = last + 1;
				const row = rows(values);
				if (row) { values = row; continue; }
				memberName = stringName(key);
				if (memberName === undefined) { values = undefined; continue; }
				let firstToken = receiverEnd + 1;
				let lastToken = last - 1;
				while (tokens[firstToken].text === '(' && close.get(firstToken) === lastToken) {
					firstToken++;
					lastToken--;
				}
				range = positionRange(tokens[firstToken], tokens[lastToken]);
			} else {
				break;
			}
			if (!values) { continue; }
			const key = memberName.toLowerCase();
			const { alternatives, next } = await member(values, key);
			const access = write && index === end ? 'write' : 'read';
			const position: MemberPosition = { position: positions.length, start, receiverEnd, range, name: memberName, access, alternatives };
			positions.push(position);
			appendGroup(byName, key, position);
			appendGroup(byAccess, access, position);
			values = next;
		}
		return { values, end: index };
	}

	async function expression(start: number, end: number, environment: Environment, write = false): Promise<Values> {
		let sole;
		for (let index = start; index < end;) {
			checkCancellation();
			const result = await chain(index, end, environment, write);
			if (index === start && result.end === end) { sole = result.values; }
			index = result.end;
		}
		return sole;
	}

	//#endregion

	//#region Объявления и присваивания
	function assignment(start: number, end: number) {
		if (!word(tokens[start])) { return undefined; }
		let index = start + 1;
		while (index < end) {
			checkCancellation();
			const token = tokens[index];
			if (token.text === '=') { return index; }
			if (token.text === '.' && word(tokens[index + 1])) { index += 2; }
			else if (token.text === '[') {
				const last = close.get(index);
				if (last === undefined || last >= end) { break; }
				index = last + 1;
			} else { break; }
		}
		return undefined;
	}

	function declarations(start: number, end: number, environment: Environment) {
		for (let index = start; index < end; index++) {
			checkCancellation();
			if (!['перем', 'var'].includes(keyOf(tokens[index])) || tokens[index - 1]?.text === '.') { continue; }
			do {
				if (word(tokens[++index])) { environment.set(keyOf(tokens[index]), undefined); }
				index++;
			} while (tokens[index]?.text === ',');
		}
	}

	function withoutAssignments(start: number, end: number, incoming: Environment) {
		const environment = new Map(incoming);
		if (writes) {
			for (let index = lowerBound(writes, start); index < writes.length && writes[index].position < end; index++) {
				checkCancellation();
				const write = writes[index];
				if (write.name !== undefined) {
					environment.set(write.name, undefined);
				} else {
					for (const name of globals) { environment.set(name, undefined); }
				}
			}
		}
		clearStructures(environment);
		return environment;
	}

	function parameters(clause: Clause, environment: Environment) {
		const open = clause.start + 2;
		const end = close.get(open);
		if (end === undefined) { return; }
		for (let index = open + 1; index < end; index++) {
			checkCancellation();
			if (index === open + 1 || tokens[index - 1].text === ',') {
				if (['знач', 'val'].includes(keyOf(tokens[index]))) { index++; }
				if (word(tokens[index])) { environment.set(keyOf(tokens[index]), undefined); }
			}
			index = close.get(index) ?? index;
		}
	}
	//#endregion

	//#region Обход модуля
	function hasEarlyExit(clause: Clause) {
		checkCancellation();
		const exit = exits?.[lowerBound(exits, clause.content)];
		return exit !== undefined && exit.position < clause.end;
	}

	const moduleEnvironment: Environment = new Map();
	let declarationStart = 0;
	for (const clauses of groups.values()) {
		const clause = clauses[0];
		if (clause.kind !== 'procedure' && clause.kind !== 'function') { continue; }
		declarations(declarationStart, clause.start, moduleEnvironment);
		declarationStart = clause.end + 1;
	}
	declarations(declarationStart, tokens.length, moduleEnvironment);
	let globals = new Set(moduleEnvironment.keys());

	async function scan(start: number, end: number, environment: Environment): Promise<void> {
		for (let index = start; index < end;) {
			checkCancellation();
			const clauses = groups.get(index);
			if (clauses) {
				const first = clauses[0];
				const last = clauses[clauses.length - 1];
				switch (first.kind) {
					case 'procedure': case 'function': {
						const declared: Environment = new Map();
						parameters(first, declared);
						declarations(first.content, first.end, declared);
						const local = new Map([...moduleEnvironment, ...declared]);
						const savedGlobals = globals;
						globals = new Set([...globals].filter(name => !declared.has(name)));
						await scan(first.content, first.end, local);
						globals = savedGlobals;
						break;
					}
					case 'if': {
						const branches = [];
						const remaining = new Map(environment);
						for (const clause of clauses) {
							await expression(clause.start + 1, clause.content - 1, remaining);
							const branch = new Map(remaining);
							await scan(clause.content, clause.end, branch);
							branches.push(branch);
						}
						if (last.kind !== 'else') { branches.push(remaining); }
						join(environment, branches);
						break;
					}
					case 'for': case 'while': {
						const possibleWrites = withoutAssignments(first.start, first.end, environment);
						const loop = new Map(possibleWrites);
						if (first.kind === 'for' && each.has(keyOf(tokens[first.start + 1]))
							&& ['из', 'in'].includes(keyOf(tokens[first.start + 3]))) {
							const values = await expression(first.start + 4, first.content - 1, loop);
							loop.set(keyOf(tokens[first.start + 2]), rows(values));
						} else {
							await expression(first.start + 1, first.content - 1, loop);
						}
						await scan(first.content, first.end, loop);
						const exit = hasEarlyExit(first) ? possibleWrites : withoutAssignments(first.start, first.content, environment);
						join(environment, [exit, loop]);
						break;
					}
					case 'try': {
						const body = new Map(environment);
						const caught = withoutAssignments(first.content, first.end, environment);
						await scan(first.content, first.end, body);
						await scan(last.content, last.end, caught);
						join(environment, [body, caught]);
						break;
					}
				}
				index = last.end + 1;
				continue;
			}
			const token = tokens[index];
			if (token.text === '~' && word(tokens[index + 1]) && tokens[index + 2]?.text === ':') {
				for (const name of environment.keys()) { environment.set(name, undefined); }
				index += 3;
				continue;
			}
			if (token.kind === 'annotation' || token.kind === 'preprocessor' || token.text === ';' || token.keyword === 'async') {
				index++;
				continue;
			}
			let stop = index + 1;
			for (; stop < end && tokens[stop].text !== ';' && !groups.has(stop); stop++) {
				checkCancellation();
				if (tokens[stop].kind === 'preprocessor' || tokens[stop].kind === 'annotation') { break; }
				stop = close.get(stop) ?? stop;
			}
			const equal = assignment(index, stop);
			if (equal === undefined) {
				await expression(index, stop, environment);
			} else {
				if (equal > index + 1) { await expression(index, equal, environment, true); clearStructures(environment); }
				const values = await expression(equal + 1, stop, environment);
				if (equal === index + 1) { environment.set(keyOf(token), values); }
			}
			index = stop;
		}
	}
	//#endregion

	await scan(0, tokens.length, new Map(moduleEnvironment));
	checkCancellation();
	return { model: index.model, positions, byName, byAccess, incomplete: [...unchecked.values()] };
}
