import type { BslExportsSelection, BslExportSite } from '../contracts/bslExports';
import { objectMap } from '../analysis/forms/selection';

type Request = BslExportsSelection['requests'][number];
const fail = (): never => { throw new TypeError('Некорректная выборка analyzeBslExports.'); };
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (!objectMap(value) || Reflect.ownKeys(value).some(key => typeof key !== 'string' || !keys.includes(key))) { return fail(); }
	return value;
}
function name(value: unknown): string {
	return typeof value === 'string' && /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(value) ? value : fail();
}
const coordinate = (value: unknown): number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail();
export function normalizeBslExportsSelection(value: unknown, check: () => void): BslExportsSelection {
	const { requests } = object(value, ['requests']);
	if (!Array.isArray(requests)) { return fail(); }
	const groups = new Map<string, { request: Request; sites: Map<string, BslExportSite> }>();
	for (const entry of requests) {
		check();
		const raw = object(entry, ['kind','receiverName','methodName','sites']);
		const { kind, sites } = raw, receiverName = name(raw.receiverName);
		if (kind !== 'export' && kind !== 'visibility' || !Array.isArray(sites) ||
			kind === 'visibility' && Object.hasOwn(raw, 'methodName')) { return fail(); }
		const methodName = kind === 'export' ? name(raw.methodName) : undefined;
		const k = JSON.stringify([kind,receiverName.toLowerCase(),methodName?.toLowerCase()]);
		let group = groups.get(k);
		if (!group) {
			const request: Request = kind === 'export' ? {kind,receiverName,methodName:methodName!,sites:[]} : {kind,receiverName,sites:[]};
			group = {request,sites:new Map()};
			groups.set(k, group);
		}
		for (const value of sites) {
			check();
			const { key, position: pos } = object(value, ['key','position']);
			if (typeof key !== 'string' || !key.trim()) { return fail(); }
			const { line, character } = object(pos, ['line','character']);
			const position = {line:coordinate(line), character:coordinate(character)};
			const old = group.sites.get(key);
			if (old && (old.position.line !== position.line || old.position.character !== position.character)) { return fail(); }
			if (!old) { group.sites.set(key, {key,position}); }
		}
	}
	return {requests:[...groups.values()].filter(g => g.sites.size).map(g => ({...g.request,sites:[...g.sites.values()]}))};
}
