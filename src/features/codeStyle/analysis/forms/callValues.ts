import type { FormCallProjection } from '../../contracts/form';
import type { CallExpression, CallSite } from '../bsl/callFacts';
import { unresolvedRoute } from '../bsl/callRouting';
import { identifier, methodKey } from '../bsl/flowIndex';
import { isName, lower } from '../bsl/localValueFacts';
import { globalTargets, memberNeedsMode, memberTargets, platformTarget, platformType, metadataNameLiteral } from '../bsl/platformCalls';
import type { ProviderResult } from '../bsl/providerReturn';
import type { callOrigins, Origin } from './callOrigins';
import { accepts, type CallingSide, type FormCallIndex, type Scope } from './formCallIndex';
import { argumentType } from './callTypes';
import type { createFormTypeReads } from './dataPaths';
import type { CommonLookup } from './commonCall';
import { compatibilityPatch, dynamicBareNamesPossible, platformFormMember } from './platformFormContext';
import { callerSides, directPlatform, localTargets, platformDestination, type Route } from './callRoutes';
import type { FormModuleFacts } from './moduleFacts';

type Reads = ReturnType<typeof createFormTypeReads>;
type Value = { kind: 'type' | 'common' | 'literal'; name: string; path?: Path; origin?: CallingSide } | undefined;
type Context = { projection: FormCallProjection; dynamic: boolean; common: CommonLookup; reads: Reads; module: FormModuleFacts };
type Values = (context: Context) => Promise<readonly Value[]>;
type Path = Extract<CallExpression, { type: 'path' }>;
const missing: Values = async () => [undefined];
const known = (name?: string): Values => name ? async () => [{ kind: 'type', name }] : missing;
const resolve = async (sources: readonly Values[], context: Context) => (await Promise.all(sources.map(s => s(context)))).flat();
const combine = (sources: Values[]): Values => !sources.length ? missing :
	sources.length === 1 ? sources[0] : context => resolve(sources, context);
const byName = <T extends { name?: string }>(rows: readonly T[] | undefined, name: string) => {
	const matches = rows?.filter(r => r.name && lower(r.name) === lower(name));
	return matches?.length === 1 ? matches[0] : undefined;
};
const available = ({ projection, dynamic }: Context) =>
	projection.own && projection.rootsComplete && !(dynamic && dynamicBareNamesPossible(projection.compatibilityMode));

export function callValues(index: FormCallIndex, origins: ReturnType<typeof callOrigins>, check: () => void) {
	const { ts, pairs, byName: methods, shadow, owner } = index;
	const { flow, local, method, incoming, at } = origins;
	const names = new Set<string>(), itemNames = new Set<string>(), parameterNames = new Set<string>(), commandNames = new Set<string>();
	const context = new Set<'handlers' | 'main' | 'mode'>();
	const opening = new Map<number, number>();
	for (const [open, close] of pairs) { opening.set(close, open); }
	let registrations: Set<string> | undefined, dynamicInput = false;
	const active = new Set<string>();
	const memo = new Map<string, Values>();
	const innerMemo = new WeakMap<readonly Values[], Map<string, Values>>();
	let remaining = 0;
	function startOf(end: number): number {
		let start = end - 1;
		while (start >= 0) {
			check();
			if (ts[start].text === ']' || ts[start].text === ')') {
				const open = opening.get(start);
				if (open === undefined) { return -1; }
				if (ts[start].text === ']') { start = open - 1; continue; }
				start = identifier(ts[open - 1]) && at.has(open - 1) ? open - 1 : open;
				if (/^(?:new|новый)$/iu.test(ts[open - 2]?.text)) { start = open - 2; }
			}
			if (ts[start - 1]?.text !== '.') { return start; }
			start -= 2;
		}
		return -1;
	}
	function metadata(path: Path, allowModule: boolean): Values {
		names.add(path.root);
		return async c => {
			if (!available(c)) { return [undefined]; }
			const rows = c.projection.attributes.filter(a => lower(a.name) === lower(path.root));
			if (!rows.length && allowModule && !path.steps.length) { return [{ kind: 'common', name: path.root }]; }
			const desc = rows.length === 1 && rows[0].types;
			if (!desc) { return [undefined]; }
			const [first] = path.steps;
			if (path.steps.length === 1 && 'field' in first && /^(?:параметры|parameters)$/iu.test(first.field) &&
				desc.types?.length === 1 && !desc.typeSets?.length && !desc.typeIds?.length &&
				/^(?:(?:v8|cfg):)?(?:DynamicList|ДинамическийСписок)$/iu.test(desc.types[0])) {
				return [{ kind: 'type', name: 'DataCompositionDataParameterValues' }];
			}
			if (!path.steps.length && desc.types?.length && !desc.typeSets?.length && !desc.typeIds?.length) {
				const types = desc.types.map(raw => /^(?:v8:)?(?:ValueTable|ТаблицаЗначений)$/iu.test(raw) ? 'FormDataCollection' :
					/^(?:v8:)?(?:ValueTree|ДеревоЗначений)$/iu.test(raw) ? 'FormDataTree' :
					platformType(raw.replace(/^(?:v8|mxl):/iu, '')));
				if (types.every(t => t)) { return types.map(name => ({ kind: 'type', name: name!, path })); }
			}
			const t = await argumentType(path, c.projection, c.dynamic, c.reads);
			const values: Value[] = t.names.map(name => ({ kind: 'type', name, path }));
			if (!t.complete) { values.push(undefined); }
			return values.length ? values : [undefined];
		};
	}
	function extend(base: Values, steps: Path['steps'], side: CallingSide): Values {
		if (!steps.length) { return base; }
		return async c => (await Promise.all((await base(c)).map(async (v): Promise<readonly Value[]> => {
			check();
			if (!v || v.kind !== 'type') { return [undefined]; }
			if (v.path) { return metadata({ ...v.path, steps: [...v.path.steps, ...steps] }, false)(c); }
			let current = v.name;
			for (const step of steps) {
				if ('index' in step) {
					if (current === 'FormDataCollection' || current === 'FormDataStructureAndCollection') { current = 'FormDataCollectionItem'; }
					else if (current === 'FormDataTreeItemCollection') { current = 'FormDataTreeItem'; }
					else if (current === 'ValueList') { current = 'ValueListItem'; }
					else if (current === 'ValueTable' && side === 'server') { current = 'ValueTableRow'; }
					else { return [undefined]; }
				} else if (current === 'ValueTable' && side === 'server' && /^(?:columns|колонки)$/iu.test(step.field)) {
					current = 'ValueTableColumnCollection';
				} else if (current === 'FormTable' && side === 'client' && /^(?:currentdata|текущиеданные)$/iu.test(step.field) &&
					step === steps.at(-1)) {
					// A table descriptor does not prove the bound data source or the state of the current row.
					return [{ kind: 'type', name: 'FormDataStructure' }, { kind: 'type', name: 'FormDataCollectionItem' },
						{ kind: 'type', name: 'FormDataTreeItem' }, undefined];
				} else { return [undefined]; }
			}
			return [{ kind: 'type', name: current }];
		}))).flat();
	}
	function member(root: string, name: string, side: CallingSide, property?: string): Values | undefined {
		switch (lower(root)) {
			case 'items': case 'элементы':
				itemNames.add(name);
				return async c => {
					const item = byName(c.projection.items, name);
					if (property) {
						if (/^(?:choiceList|списоквыбора)$/iu.test(property) &&
							(item?.type === 'InputField' || item?.type === 'RadioButtonField')) { return known('ValueList')(c); }
						if (/^(?:childitems|подчиненныеэлементы)$/iu.test(property) &&
							/^(?:UsualGroup|Pages|Page|CommandBar)$/u.test(item?.type ?? '')) { return known('FormItems')(c); }
						if (item?.type === 'Table') { return extend(known('FormTable'), [{ field: property }], side)(c); }
						return missing(c);
					}
					return known(item?.type === 'Table' ? 'FormTable' : undefined)(c);
				};
			case 'commands': case 'команды':
				commandNames.add(name);
				return async c => known(c.projection.commands?.filter(n => lower(n) === lower(name)).length === 1 ? 'FormCommand' : undefined)(c);
			case 'parameters': case 'параметры':
				if (side !== 'server') { return missing; }
				parameterNames.add(name);
				return async c => {
					const desc = byName(c.projection.parameters, name)?.types;
					if (!desc?.types?.length || desc.typeIds?.length || desc.typeSets?.length) { return [undefined]; }
					return desc.types.map(raw => {
						const type = platformType(raw.replace(/^v8:/iu, ''));
						return type ? { kind: 'type', name: type } : undefined;
					});
				};
		}
	}
	type Frame = { scope: Scope; side: CallingSide; worlds: number; args?: readonly Values[] };
	function argument(frame: Frame, call: CallSite, pos: number, target: Scope['method']): Values {
		if (!accepts(target, call)) { return missing; }
		const arg = call.args.find(a => a.index === pos);
		if (arg) { return value(frame, arg); }
		const literal = target.parameters?.()?.[pos].defaultValue;
		if (literal?.kind !== 'string' || !isName(literal.value)) { return missing; }
		names.add(literal.value);
		return async () => [{ kind: 'literal', name: literal.value }];
	}
	function parameter(frame: Frame, name: string): Values {
		const { scope, side } = frame, target = scope.method, key = lower(target.name);
		const pos = [...scope.params].indexOf(name);
		if (frame.args) { return frame.args[pos] ?? missing; }
		if (!index.complete || target.exported || !(index.guard(scope) & frame.worlds & index.guards.side(side))) { return missing; }
		if (!registrations) {
			registrations = new Set();
			for (const t of ts) {
				check();
				const i = t.codeIndex;
				if (t.kind !== 'word' || ts[i - 1]?.text === '.') { continue; }
				if (/^(?:выполнить|execute)$/iu.test(t.text)) { dynamicInput = true; break; }
				if (ts[i + 1]?.text !== '(' ||
					!/^(?:описаниеоповещения|notifydescription|callbackdescription|подключитьобработчикожидания|attachidlehandler|подключитьобработчикоповещения|attachnotificationhandler)$/iu.test(t.text)) { continue; }
				const handler = metadataNameLiteral(ts[i + 2]);
				if (!handler || ![',', ')'].includes(ts[i + 3]?.text)) { dynamicInput = true; break; }
				registrations.add(lower(handler));
			}
		}
		if (dynamicInput || registrations.has(key)) { return missing; }
		const calls = incoming.get(key);
		if (!calls?.length) { return missing; }
		context.add('handlers');
		const sources: Values[] = [];
		for (const site of calls) {
			check();
			const present = index.guards.at(site.calleeToken.codeIndex) & frame.worlds;
			if (!present) { continue; }
			const s = owner(site), caller = index.side(s, site.calleeToken.codeIndex);
			if (caller === 'unknown') { return missing; }
			for (const sourceSide of callerSides(caller) as readonly CallingSide[]) {
				if (!(present & index.guards.side(sourceSide))) { continue; }
				// A dual-side method runs locally. A server method also receives calls from the client.
				if (sourceSide !== side && !(sourceSide === 'client' && target.side === 'server')) { continue; }
				const candidates = localTargets(index, site, sourceSide, frame.worlds);
				if (candidates.length !== 1 || !candidates[0]) { return missing; }
				if (candidates[0] !== scope) { continue; }
				sources.push(argument({ scope: s, side: sourceSide, worlds: frame.worlds }, site, pos, target));
			}
		}
		const values = combine(sources);
		return c => {
			const handlers = c.projection.handlers;
			return !handlers || handlers.includes(key) || c.module.handlerCanChange('form') ||
				c.module.handlerCanChange('item') || c.module.handlerCanChange('command') ? missing(c) : values(c);
		};
	}
	function root(frame: Frame, i: number, steps: Path['steps']): Values {
		const { scope, side } = frame, token = ts[i], name = lower(token.text);
		const body = index.body(scope), key = methodKey(body);
		const binding = flow.binding(key, token);
		const form = binding === 'none' && !scope.method.noContext && !shadow(scope, name);
		if (form) {
			const [first, second] = steps;
			if (!steps.length && /^(?:items|элементы)$/u.test(name)) { return known('FormAllItems'); }
			if (first && 'field' in first && (steps.length === 1 ||
				steps.length === 2 && 'field' in second && /^(?:items|элементы)$/u.test(name))) {
				const specific = member(name, first.field, side, second && 'field' in second ? second.field : undefined);
				if (specific) { return specific; }
			}
			if (/^(?:этаформа|этотобъект|thisform|thisobject)$/u.test(name)) {
				if (!steps.length) { return known('ClientApplicationForm'); }
				if (!first || !('field' in first)) { return missing; }
				if (steps.length === 2 && 'field' in steps[1]) {
					const specific = member(first.field, steps[1].field, side);
					if (specific) { return specific; }
				}
				return metadata({ type: 'path', root: first.field, steps: steps.slice(1) }, false);
			}
			if (name === 'параметры' || name === 'parameters') { return !steps.length && side === 'server' ? known('FormDataStructure') : missing; }
			const prop = platformFormMember(name, side, undefined, false);
			if (prop) { return prop !== 'unknown' && !steps.length ? known(prop.type) : missing; }
		}
		if (binding === 'unknown') { return missing; }
		const source = method(scope, side, frame.worlds);
		const origins = source.positions.get(i);
		if (!origins && binding === 'none' && !shadow(scope, name)) {
			if (scope.method.noContext && steps.length) { return missing; }
			return metadata({ type: 'path', root: token.text, steps }, !methods.has(name));
		}
		if (!source.valid) { return missing; }
		if (steps.length) { return extend(root(frame, i, []), steps, side); }
		if (binding === 'local') {
			const proof = local.read(body, { kind: 'path', at: i })?.proof;
			if (proof?.objectKind) { return known(platformType(proof.objectKind)); }
		}
		const values = combine((origins ?? ['entry'] as const).map(o => o === 'unknown' ? missing :
			o === 'entry' ? binding === 'parameter' ? parameter(frame, name) : missing : value(frame, o)));
		if (binding !== 'none') { return values; }
		names.add(token.text);
		return c => available(c) && !c.projection.attributes.some(r => lower(r.name) === name) &&
			!platformFormMember(name, side, c.projection.compatibilityMode, false) &&
			!/^(?:items|элементы|commands|команды|thisform|этаформа|thisobject|этотобъект)$/u.test(name) ? values(c) : missing(c);
	}
	function providerValue(result: ProviderResult, args: readonly Values[], c: Context, origin: CallingSide): ReturnType<Values> {
		if (result.kind === 'argument') { return (args[result.index] ?? missing)(c); }
		if (result.kind === 'eval') {
			return providerValue(result.source, args, c, origin).then(values => values.map((v): Value =>
				v?.kind === 'literal' && isName(v.name) && !result.excluded.includes(lower(v.name)) ?
					{ kind: 'common', name: v.name, origin } : undefined));
		}
		if (result.kind === 'constructor') { return known(platformType(result.name))(c); }
		return Promise.resolve<Value[]>([{ kind: result.kind === 'literal' ? 'literal' : 'common', name: result.name, origin }]);
	}
	function result(frame: Frame, site: CallSite, from: number): Values {
		const key = lower(site.callee), { side, scope } = frame;
		const args = site.args.map(a => [a.index, value(frame, a)] as const);
		if (site.receiver || site.computed) {
			if (memberNeedsMode(key)) { context.add('mode'); }
			const receiver = value(frame, { from, end: site.calleeToken.codeIndex - 1 });
			return async c => (await Promise.all((await receiver(c)).map(async v => {
				if (v?.kind === 'common') {
					const found = await c.common.result(v.name, site, side, v.origin);
					if (!found) { return [undefined]; }
					const params = Array.from({ length: found.method.signature!.parameterCount }, (_, i) => {
						const supplied = args.find(([n]) => n === i)?.[1];
						const d = found.method.parameters?.()?.[i].defaultValue;
						return supplied ?? (d?.kind === 'string' ? async (): Promise<Value[]> => [{ kind: 'literal', name: d.value }] : missing);
					});
					return providerValue(found.result, params, c, found.side);
				}
				const target = v?.kind === 'type' && platformTarget(memberTargets(v.name, key), site, side,
					compatibilityPatch(c.projection.compatibilityMode));
				return known(target ? target.result : undefined)(c);
			}))).flat();
		}
		if (methods.has(key)) {
			return combine(localTargets(index, site, side, frame.worlds).map(target => {
				if (target === 'missing') {
					const alternatives = globalTargets(key);
					if (!alternatives) { return missing; }
					names.add(site.callee);
					if (alternatives.some(t => t.since)) { context.add('mode'); }
					if (alternatives.some(t => t.owner.endsWith('Object'))) { context.add('main'); }
					return async c => known(directPlatform(index, site, side, c.projection, c.dynamic, true)?.result)(c);
				}
				if (!target || !accepts(target.method, site) || target.method.signature?.kind !== 'function' ||
					target.method.side === 'unknown') { return missing; }
				const actual = target.method.side === 'both' ? side : target.method.side;
				const summary = method(target, actual, frame.worlds);
				if (summary.fallthrough) { return missing; }
				const params = Array.from({ length: target.method.signature.parameterCount }, (_, i) =>
					args.find(([n]) => n === i)?.[1] ?? argument(frame, site, i, target.method));
				const inner: Frame = { scope: target, side: actual, worlds: frame.worlds, args: params };
				return combine([...summary.returns].map(r => value(inner, { from: r.from + 1, end: r.end })));
			}));
		}
		if (shadow(scope, key)) { return missing; }
		const targets = globalTargets(key);
		if (!targets) { return missing; }
		if (!scope.method.noContext && !site.platform) { names.add(site.callee); }
		if (targets.some(t => t.since)) { context.add('mode'); }
		if (targets.some(t => t.owner.endsWith('Object'))) { context.add('main'); }
		if (/^(?:вычислить|eval)$/u.test(key) && site.argumentCount === 1 && args.length) {
			return async c => {
				if (!directPlatform(index, site, side, c.projection, c.dynamic)) { return [undefined]; }
				return (await args[0][1](c)).map((v): Value => v?.kind === 'literal' && isName(v.name) &&
					available(c) && !shadow(scope, lower(v.name)) && names.has(v.name) && !methods.has(lower(v.name)) &&
					!platformFormMember(v.name, side, c.projection.compatibilityMode, false) &&
					!/^(?:items|элементы|commands|команды|thisform|этаформа|thisobject|этотобъект)$/iu.test(v.name) &&
					!c.projection.attributes.some(r => lower(r.name) === lower(v.name)) ? { kind: 'common', name: v.name, origin: side } : undefined);
			};
		}
		return async c => known(directPlatform(index, site, side, c.projection, c.dynamic)?.result)(c);
	}
	function expression(frame: Frame, from: number, end: number): Values {
		while (ts[from]?.text === '(' && pairs.get(from) === end - 1) { from++; end--; }
		if (end <= from || from < 0) { return missing; }
		const literal = end === from + 1 && metadataNameLiteral(ts[from]);
		if (literal) { names.add(literal); return async () => [{ kind: 'literal', name: literal }]; }
		if (/^(?:new|новый)$/iu.test(ts[from].text) && identifier(ts[from + 1]) &&
			(end === from + 2 || ts[from + 2]?.text === '(' && pairs.get(from + 2) === end - 1)) {
			return known(platformType(ts[from + 1].text));
		}
		const call = opening.get(end - 1), site = call && at.get(call - 1);
		if (site && startOf(end) === from) { return result(frame, site, from); }
		const steps: Path['steps'][number][] = [];
		let prefix = end;
		while (prefix > from + 1) {
			check();
			if (ts[prefix - 2].text === '.' && identifier(ts[prefix - 1])) {
				steps.push({ field: ts[prefix - 1].text });
				prefix -= 2;
			} else if (ts[prefix - 1].text === ']') {
				const i = opening.get(prefix - 1);
				if (i === undefined || i <= from || i + 2 >= prefix) { return missing; }
				const name = prefix === i + 3 && metadataNameLiteral(ts[i + 1]);
				steps.push(name ? { field: name } : { index: true });
				prefix = i;
			} else { break; }
		}
		steps.reverse();
		if (prefix === from + 1 && identifier(ts[from])) { return root(frame, from, steps); }
		return steps.length ? extend(value(frame, { from, end: prefix }), steps, frame.side) : missing;
	}
	function value(frame: Frame, span: Origin): Values {
		check();
		const key = frame.side + ':' + frame.worlds + ':' + span.from + ':' + span.end;
		if (active.has(key) || active.size > 64 || --remaining < 0) { return missing; }
		const cache = frame.args ? innerMemo.get(frame.args) ?? new Map<string, Values>() : memo;
		if (frame.args) { innerMemo.set(frame.args, cache); }
		const cached = cache.get(key);
		if (cached) { return cached; }
		active.add(key);
		const evaluate = expression(frame, span.from, span.end);
		active.delete(key);
		let pending: ReturnType<Values> | undefined, projection: FormCallProjection | undefined;
		const compute: Values = c => evaluate(c).then(result => {
			check();
			if (result.length < 2) { return result; }
			const distinct = new Map<string, Value>();
			for (const v of result) {
				check();
				distinct.set(v ? v.kind + ':' + lower(v.name) + ':' + (v.origin ?? '') + (v.path ? JSON.stringify(v.path) : '') : '', v);
				if (distinct.size > 64) { return [undefined]; }
			}
			return [...distinct.values()];
		});
		const values: Values = c => {
			if (projection !== c.projection) { projection = c.projection; pending = undefined; }
			return pending ??= compute(c);
		};
		cache.set(key, values);
		return values;
	}
	function receiver(site: CallSite, side: CallingSide) {
		remaining = 8 * ts.length;
		if (memberNeedsMode(site.callee)) { context.add('mode'); }
		const scope = owner(site), end = site.calleeToken.codeIndex - 1, from = startOf(end);
		const sources: Values[] = [];
		// Follow definitions, calls and returns under the same assignment of flags.
		// A pair represents the client and server in one compilation environment.
		const active = index.guards.at(site.calleeToken.codeIndex) & index.guards.side(side);
		for (let mask = active; mask; mask &= mask - 1) {
			check();
			const bit = mask & -mask;
			const worlds = bit | (side === 'client' ? bit << 1 : bit >>> 1);
			sources.push(value({ scope, side, worlds }, { from, end }));
		}
		const get = combine(sources);
		return async (c: Context): Promise<Route[]> => {
			check();
			const values = await get(c);
			return Promise.all(values.map(async v => {
				check();
				if (v?.kind === 'common') { return { side, ...await c.common.route(v.name, site, side, v.origin) }; }
				const target = v?.kind === 'type' && platformTarget(memberTargets(v.name, site.callee), site,
					side, compatibilityPatch(c.projection.compatibilityMode));
				return { side, ...(target ? platformDestination(target) : unresolvedRoute) };
			}));
		};
	}
	return { names, itemNames, parameterNames, commandNames, context, receiver };
}
