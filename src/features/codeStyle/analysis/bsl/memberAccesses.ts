import { appendGroup } from './orderedGroups';
import { each, filled, type Clause, type MemberAccessIndex } from './memberAccessIndex';
import { receiverAlternative, type ObjectValue } from './receiverAlternative';
import type { BslMemberAccess, BslReceiverAlternative } from '../../contracts/bslFlow';
import type { RangeDto, UncheckedReason } from '../../contracts/diagnostics';
import type { MetadataApi, MetadataResolvedMemberResult } from '../../contracts/metadata';
import type { MetadataIncomplete, MetadataValueType } from '../metadata/valueTypes';
import type { BslModuleInfo, BslToken } from './types';

export { memberAccessIndex } from './memberAccessIndex';

type Manager = { kind: string; ref: Set<string>; object: Set<string> };
type ObjectName = { kind: string; name: string };
type Variant = ObjectValue | (ObjectName & { mode: 'manager'; methods: Manager }) |
	{ mode: 'literal'; literal: string } | { mode: 'structure'; fields: Environment } |
	{ mode: 'unknown'; reasons?: readonly MetadataIncomplete[] };
type Values = Variant[] | undefined;
type Environment = Map<string, Values>;
type Evaluation<T> = Generator<Promise<unknown> | Evaluation<unknown>, T, unknown>;
const delegationLimit = 64;

// Keep the local walk synchronous between reads and resume in the same environment.
function* answer<T>(pending: Promise<T>): Evaluation<T> {
	return (yield pending) as T;
}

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
const validMemberName = (name: string) => /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name);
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

function join(target: Environment, branches: Environment[], check: () => void) {
	check();
	// Each branch inherits every original key, even when its value becomes unknown.
	const initialSize = target.size;
	let values: Values[] | undefined, steps = 0;
	for (let i = 0; i < branches.length; i++) {
		if (++steps % 256 === 0) { check(); }
		const branch = branches[i];
		if (i > 0 && branch.size <= initialSize) { continue; }
		for (const name of branch.keys()) {
			if (++steps % 256 === 0) { check(); }
			if (i > 0 && target.has(name)) { continue; }
			values ??= new Array<Values>(branches.length);
			for (let j = 0; j < branches.length; j++) {
				if (++steps % 256 === 0) { check(); }
				values[j] = branches[j].get(name);
			}
			target.set(name, merge(values));
		}
	}
	check();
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

function positionRange(first: BslToken, last: BslToken) {
	const start = first.range.start;
	const end = last.range.end;
	return first === last && first.kind === 'string' ? {
		start: { ...start, character: start.character + 1 },
		end: { ...end, character: end.character - 1 },
	} : { start, end };
}

//#endregion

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
	const { model: { codeTokens: tokens }, groups, close, writes, exits, wordAt, nameAt } = index;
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

	function initial(name: string, environment: Environment): Values | Promise<Values> {
		if (environment.has(name)) { return environment.get(name); }
		if (!thisObject) { return undefined; }
		if (name === 'этотобъект' || name === 'thisobject') { return [thisObject]; }
		return metadataMember(thisObject, name).then(member => member && fieldValues(member.type, member.rowType));
	}

	function* member(values: Variant[], name: string) {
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
		type Result = { alternative: BslReceiverAlternative; next?: Values };
		async function readVariant(value: ObjectValue, index: number): Promise<Result> {
			const { type, missing } = pending ? { type: value.type, missing: undefined } : await resolvedType(value);
			const result = pending ? await pending[index] : type && !missing ? await metadata.resolveMember(type, name) : undefined;
			const member = result && acceptMemberResult(result);
			return { alternative: receiverAlternative(value, type, result, missing),
				next: member && await fieldValues(member.type, member.rowType) };
		}
		function resolveVariant(value: Variant, index: number): Result | Promise<Result> {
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
			return readVariant(value, index);
		}
		const variants = values.map(resolveVariant);
		const results = variants.every((result): result is Result => !(result instanceof Promise))
			? variants : yield* answer(Promise.all(variants));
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
	function* argumentsOf(open: number, end: number, environment: Environment, depth: number, mayWrite = false): Evaluation<Values[]> {
		const args = [];
		const writable = [];
		let start = open + 1;
		for (let index = start; index <= end; index++) {
			checkCancellation();
			if (index === end || tokens[index].text === ',') {
			args.push(yield* expression(start, index, environment, depth + 1));
				if (mayWrite && index === start + 1 && wordAt(start)) { writable.push(nameAt(start)); }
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

	async function objectResult(value: ObjectValue): Promise<Values> {
		const { type, missing } = await resolvedType(value);
		const alternative = !missing && type?.alternatives[0];
		if (!alternative || !type) { return undefined; }
		const result = await metadata.resolveType(type, { alternative: alternative.key, representation: 'object' });
		return result.status === 'ready' ? fieldValues(result.type) : undefined;
	}

	function callResult(value: Variant, method: string): Values | Promise<Values> {
		if (value.mode === 'manager') {
			const mode = value.methods.ref.has(method) ? 'ref' : value.methods.object.has(method) ? 'object' : undefined;
			return mode && [{ mode, kind: value.kind, name: value.name }];
		}
		if (method === 'получитьобъект' || method === 'getobject') {
			if (value.mode === 'unknown') { return [value]; }
			if (value.mode === 'ref') { return objectResult(value); }
		}
		return undefined;
	}

	function* chain(start: number, end: number, environment: Environment, depth: number, write: boolean): Evaluation<{ values: Values; end: number }> {
		const token = tokens[start];
		const isWord = wordAt(start);
		const name = isWord ? nameAt(start) : token.text;
		const next = tokens[start + 1];
		const label = literal(token);
		let index = start + 1;
		let values: Values;
		const manager = managers.get(name);
		const groupEnd = token.text === '(' ? close.get(start) : undefined;
		const callEnd = next?.text === '(' ? close.get(index) : undefined;
		if (manager && next?.text === '.' && wordAt(start + 2) &&
			!environment.has(name) && !(thisObject && (yield* answer(metadataMember(thisObject, name))))) {
			values = [{ mode: 'manager', kind: manager.kind, name: tokens[start + 2].text, methods: manager }];
			index = start + 3;
		} else if (label !== undefined) {
			values = [{ mode: 'literal', literal: label }];
		} else if (groupEnd !== undefined && groupEnd < end) {
			index = groupEnd + 1;
			values = yield* expression(start + 1, index - 1, environment, depth + 1);
		} else if ((name === 'новый' || name === 'new') && wordAt(start + 1)) {
			index = start + 2;
			const type = nameAt(start + 1);
			const constructorEnd = close.get(index);
			if (constructorEnd !== undefined && constructorEnd < end && tokens[index].text === '(') {
				const args = yield* argumentsOf(index, constructorEnd, environment, depth);
				index = constructorEnd + 1;
				if (type === 'структура' || type === 'structure') { values = structure(args); }
			}
		} else if ((isWord || token.text === '?') && callEnd !== undefined && callEnd < end) {
			const args = yield* argumentsOf(index, callEnd, environment, depth, token.text !== '?' && !filled.has(name));
			index = callEnd + 1;
			if (token.text === '?' && args.length === 3) { values = merge(args.slice(1)); }
		} else if (isWord) {
			const value = initial(name, environment);
			values = value instanceof Promise ? yield* answer(value) : value;
		}
		while (index < end) {
			checkCancellation();
			const receiverEnd = index;
			const operator = tokens[index].text;
			let range;
			let memberName;
			if (operator === '.' && wordAt(index + 1) && index + 1 < end) {
				const property = tokens[index + 1];
				range = property.range;
				memberName = property.text;
				index += 2;
				const methodEnd = tokens[index]?.text === '(' ? close.get(index) : undefined;
				if (methodEnd !== undefined && methodEnd < end) {
					const method = nameAt(receiverEnd + 1);
					const results = values?.map(value => callResult(value, method));
					const returned = results && merge(results.every((value): value is Values => !(value instanceof Promise))
						? results : yield* answer(Promise.all(results)));
				yield* argumentsOf(index, methodEnd, environment, depth, !returned);
					if (values?.some(value => value.mode === 'structure')) { clearStructures(environment); }
					values = returned;
					index = methodEnd + 1;
					continue;
				}
			} else if (operator === '[') {
				const last = close.get(index);
				if (last === undefined || last >= end) { break; }
				const key = yield* expression(index + 1, last, environment, depth + 1);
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
			const key = operator === '.' ? nameAt(receiverEnd + 1) : memberName.toLowerCase();
			const { alternatives, next } = yield* member(values, key);
			const access = write && index === end ? 'write' : 'read';
			const position: MemberPosition = { position: positions.length, start, receiverEnd, range, name: memberName, access, alternatives };
			positions.push(position);
			appendGroup(byName, key, position);
			appendGroup(byAccess, access, position);
			values = next;
		}
		return { values, end: index };
	}

	function* expression(start: number, end: number, environment: Environment, depth: number, write = false): Evaluation<Values> {
		if (depth === delegationLimit) { return (yield expression(start, end, environment, 0, write)) as Values; }
		let sole;
		for (let index = start; index < end;) {
			checkCancellation();
			const result = yield* chain(index, end, environment, depth, write);
			if (index === start && result.end === end) { sole = result.values; }
			index = result.end;
		}
		return sole;
	}

	//#endregion

	//#region Объявления и присваивания
	function assignment(start: number, end: number) {
		if (!wordAt(start)) { return undefined; }
		let index = start + 1;
		while (index < end) {
			checkCancellation();
			const token = tokens[index];
			if (token.text === '=') { return index; }
			if (token.text === '.' && wordAt(index + 1)) { index += 2; }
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
			if (tokens[index].kind !== 'word' || !['перем', 'var'].includes(nameAt(index)) || tokens[index - 1]?.text === '.') { continue; }
			do {
				if (wordAt(++index)) { environment.set(nameAt(index), undefined); }
				index++;
			} while (tokens[index]?.text === ',');
		}
	}

	function withoutAssignments(start: number, end: number, incoming: Environment) {
		const environment = new Map(incoming);
		for (let index = lowerBound(writes, start); index < writes.length && writes[index].position < end; index++) {
			checkCancellation();
			const write = writes[index];
			if (write.name !== undefined) {
				environment.set(write.name, undefined);
			} else {
				for (const name of globals) { environment.set(name, undefined); }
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
				if (['знач', 'val'].includes(nameAt(index))) { index++; }
				if (wordAt(index)) { environment.set(nameAt(index), undefined); }
			}
			index = close.get(index) ?? index;
		}
	}
	//#endregion

	//#region Обход модуля
	function hasEarlyExit(clause: Clause) {
		checkCancellation();
		const exit = exits[lowerBound(exits, clause.content)];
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

	function* scan(start: number, end: number, environment: Environment, depth = 0): Evaluation<void> {
		if (depth === delegationLimit) { yield scan(start, end, environment); return; }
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
						yield* scan(first.content, first.end, local, depth + 1);
						globals = savedGlobals;
						break;
					}
					case 'if': {
						const branches = [];
						const remaining = new Map(environment);
						for (const clause of clauses) {
							yield* expression(clause.start + 1, clause.content - 1, remaining, depth);
							const branch = new Map(remaining);
							yield* scan(clause.content, clause.end, branch, depth + 1);
							branches.push(branch);
						}
						if (last.kind !== 'else') { branches.push(remaining); }
						join(environment, branches, checkCancellation);
						break;
					}
					case 'for': case 'while': {
						const possibleWrites = withoutAssignments(first.start, first.end, environment);
						const loop = new Map(possibleWrites);
						if (first.kind === 'for' && each.has(nameAt(first.start + 1))
							&& ['из', 'in'].includes(nameAt(first.start + 3))) {
							const values = yield* expression(first.start + 4, first.content - 1, loop, depth);
							loop.set(nameAt(first.start + 2), rows(values));
						} else {
							yield* expression(first.start + 1, first.content - 1, loop, depth);
						}
						yield* scan(first.content, first.end, loop, depth + 1);
						const exit = hasEarlyExit(first) ? possibleWrites : withoutAssignments(first.start, first.content, environment);
						join(environment, [exit, loop], checkCancellation);
						break;
					}
					case 'try': {
						const body = new Map(environment);
						const caught = withoutAssignments(first.content, first.end, environment);
						yield* scan(first.content, first.end, body, depth + 1);
						yield* scan(last.content, last.end, caught, depth + 1);
						join(environment, [body, caught], checkCancellation);
						break;
					}
				}
				index = last.end + 1;
				continue;
			}
			const token = tokens[index];
			if (token.text === '~' && wordAt(index + 1) && tokens[index + 2]?.text === ':') {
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
				yield* expression(index, stop, environment, depth);
			} else {
				if (equal > index + 1) { yield* expression(index, equal, environment, depth, true); clearStructures(environment); }
				const values = yield* expression(equal + 1, stop, environment, depth);
				if (equal === index + 1) { environment.set(nameAt(index), values); }
			}
			index = stop;
		}
	}
	//#endregion

	// Start a fresh synchronous stack at the delegation limit and resume its parent in order.
	const callers: Evaluation<unknown>[] = [];
	let walk: Evaluation<unknown> = scan(0, tokens.length, new Map(moduleEnvironment));
	let value: unknown;
	for (;;) {
		const step = walk.next(value);
		if (step.done) {
			const caller = callers.pop();
			if (!caller) { break; }
			walk = caller;
			value = step.value;
		} else if (step.value instanceof Promise) {
			value = await step.value;
		} else {
			callers.push(walk);
			walk = step.value;
			value = undefined;
		}
	}
	checkCancellation();
	return { model: index.model, positions, byName, byAccess, incomplete: [...unchecked.values()] };
}
