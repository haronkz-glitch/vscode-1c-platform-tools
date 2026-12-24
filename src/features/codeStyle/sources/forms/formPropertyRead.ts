import { readFile } from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';
import type { CancellationToken } from 'vscode';
import type { FormPropertyFact } from '../../contracts/form';
import { createHostCache } from '../../cache/hostCache';
import { checkCancellation } from '../../core/sourceError';
import {
	itemIdentity,
	attributeIdentity,
	fieldType,
	unknownFact,
	type PropertySnapshot,
	type SupplementReader,
} from '../../analysis/forms/formProperties';
import { objectMap } from '../../analysis/forms/selection';

type Obj = Record<string, unknown>;
const arr = (v: unknown): unknown[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const local = (key: string) => key.split(':').at(-1)!;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
function direct(node: unknown, name: string): unknown[] {
	return objectMap(node)
		? Object.entries(node)
				.filter(([k]) => !k.startsWith('@_') && local(k) === name)
				.flatMap(([, v]) => arr(v))
		: [];
}
const one = (n: unknown, k: string) => {
	const a = direct(n, k);
	return a.length === 1 ? a[0] : undefined;
};
const attr = (n: Obj, k: string) => {
	const a = Object.keys(n).filter((s) => s.startsWith('@_') && local(s.slice(2)) === k);
	return a.length === 1 ? str(n[a[0]]) : undefined;
};
const ident = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const validPath = (p: unknown): p is string => typeof p === 'string' && p.split('.').every((s) => ident.test(s));
type Facts = Map<string, FormPropertyFact>;
function put(map: Map<string, Facts>, key: string, fact: FormPropertyFact) {
	const facts = map.get(key) ?? new Map<string, FormPropertyFact>();
	map.set(key, facts);
	facts.set(fact.name, facts.has(fact.name) ? unknownFact(fact.name, 'Неоднозначная идентичность в форме.') : fact);
}
function userVisible(node: Obj, edt: boolean): FormPropertyFact {
	const name = 'UserVisible',
		v = direct(node, edt ? 'userVisible' : name);
	if (!v.length) {
		return edt ? unknownFact(name) : { name, state: 'present', value: { common: true, hasOverrides: false } };
	}
	if (v.length !== 1) {
		return unknownFact(name);
	}
	if (v[0] !== '' && !objectMap(v[0])) {
		return unknownFact(name);
	}
	const xs = direct(v[0], edt ? 'common' : 'Common'),
		lex = xs[0];
	const knownChildren =
		!objectMap(v[0]) ||
		Object.keys(v[0]).every(
			(k) => k.startsWith('@_') || ['common', 'value', 'values'].includes(local(k).toLowerCase()),
		);
	const common =
		xs.length === 1 && (lex === 'true' || lex === 'false')
			? lex === 'true'
			: edt && !xs.length && knownChildren
				? false
				: 'unknown';
	const hasOverrides = direct(v[0], edt ? 'values' : 'Value').length > 0 || direct(v[0], 'value').length > 0;
	return { name, state: 'present', value: { common, hasOverrides: knownChildren ? hasOverrides : 'unknown' } };
}
function useAlways(node: Obj, edt: boolean): FormPropertyFact {
	const name = 'UseAlwaysPaths',
		parents = direct(node, edt ? 'notDefaultUseAlwaysAttributes' : 'UseAlways');
	const paths: unknown[] = [];
	for (const v of parents) {
		if (edt) {
			if (!objectMap(v) || Object.keys(v).some((k) => !k.startsWith('@_') && local(k) !== 'segments')) {
				return unknownFact(name);
			}
			const seg = direct(v, 'segments');
			paths.push(seg.length && seg.every((s) => typeof s === 'string') ? seg.join('.') : undefined);
		} else {
			if (v !== '' && !objectMap(v)) {
				return unknownFact(name);
			}
			const fields = direct(v, 'Field');
			if (objectMap(v) && Object.keys(v).some((k) => !k.startsWith('@_') && local(k) !== 'Field')) {
				return unknownFact(name);
			}
			paths.push(...fields);
		}
	}
	return paths.every(validPath) ? { name, state: 'present', value: [...new Set(paths)] } : unknownFact(name);
}
export function readFormPropertySnapshot(text: string, format: string): PropertySnapshot {
	const item = new Map<string, Facts>(),
		attribute = new Map<string, Facts>();
	const snapshot = { item, attribute },
		edt = format === 'edt';
	if ((!edt && format !== 'designer') || /<!DOCTYPE\b/i.test(text)) {
		return snapshot;
	}
	let root: unknown;
	try {
		root = new XMLParser({
			ignoreAttributes: false,
			parseTagValue: false,
			parseAttributeValue: false,
			trimValues: true,
			preserveOrder: false,
			processEntities: false,
			removeNSPrefix: false,
			ignoreDeclaration: true,
		}).parse(text, true);
	} catch {
		return snapshot;
	}
	if (!objectMap(root)) {
		return snapshot;
	}
	const tag = Object.keys(root).find((k) => local(k) === 'Form'),
		form = tag && root[tag];
	if (!tag || !objectMap(form)) {
		return snapshot;
	}
	const ns = tag.includes(':') ? '@_xmlns:' + tag.split(':')[0] : '@_xmlns';
	if (form[ns] !== (edt ? 'http://g5.1c.ru/v8/dt/form' : 'http://v8.1c.ru/8.3/xcf/logform')) {
		return snapshot;
	}
	function visit(node: Obj, parent: string) {
		const child = edt ? node : one(node, 'ChildItems');
		if (!objectMap(child)) {
			return;
		}
		const es = edt
			? ([['items', direct(child, 'items')]] as const)
			: Object.entries(child).filter(([k]) => !k.startsWith('@_'));
		for (const [k, list] of es) {
			for (const row of arr(list)) {
				if (!objectMap(row)) {
					continue;
				}
				const name = edt ? str(one(row, 'name')) : attr(row, 'name'),
					id = edt ? str(one(row, 'id')) : attr(row, 'id');
				if (!name) {
					continue;
				}
				const key = itemIdentity(parent, name, id);
				if (
					direct(row, edt ? 'userVisible' : 'UserVisible').length ||
					(edt ? local(attr(row, 'type') ?? '') === 'FormField' : fieldType(local(k)))
				) {
					put(item, key, userVisible(row, edt));
				}
				visit(row, key);
			}
		}
	}
	visit(form, '');
	for (const row of edt ? direct(form, 'attributes') : direct(one(form, 'Attributes'), 'Attribute')) {
		if (!objectMap(row)) {
			continue;
		}
		const name = edt ? str(one(row, 'name')) : attr(row, 'name');
		if (name) {
			put(attribute, attributeIdentity(name), useAlways(row, edt));
		}
	}
	return snapshot;
}

/** One ready/in-flight value belongs to the parent form model, never to individual filters or subscribers. */
export function formSupplement(
	file: string,
	format: string,
	version: string,
	assertVersion: () => Promise<void>,
	load: (file: string) => Promise<string> = (file) => readFile(file, 'utf8'),
): SupplementReader {
	const memo = createHostCache<'supplement', PropertySnapshot>();
	return async (token: CancellationToken) => {
		checkCancellation(token);
		await assertVersion();
		const result = await memo.getOrCompute(
			'supplement',
			version,
			token,
			async (active) => {
				checkCancellation(active);
				await assertVersion();
				const text = await load(file);
				checkCancellation(active);
				const value = readFormPropertySnapshot(text, format);
				await assertVersion();
				checkCancellation(active);
				return value;
			},
			() => true,
		);
		await assertVersion();
		checkCancellation(token);
		return result;
	};
}
