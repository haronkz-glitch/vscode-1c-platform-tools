import { typeDescription } from '../metadata/resolveTypes';
import type { FormRecord, FormSection, FormBindingEvidence, FormPathEvidence } from '../../contracts/form';
import { objectMap } from './selection';

type Obj = Record<string, unknown>;
export type FormRow = Row;
type Row = FormRecord & { readonly source: Obj; readonly ownerKind?: 'form' | 'item' | 'command' };
export type StructSection = Exclude<FormSection, 'bindings' | 'dataPaths' | 'contextAssignments' | 'callArguments' | 'dynamicListFields' | 'rootAttributes'>;
const names = (v: unknown) => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Obj => (objectMap(v) ? v : {});
const lower = (v: unknown) => (names(v) ?? '').toLowerCase();
export const idPath = (...parts: string[]) => parts.map(encodeURIComponent).join(':');
function numbered(identity: string, counts: Map<string, number>): string {
	const count = (counts.get(identity) ?? 0) + 1;
	counts.set(identity, count);
	return count === 1 ? identity : identity + '#' + count;
}
function index(rows: readonly Row[]): Map<string, readonly Row[]> {
	const map = new Map<string, Row[]>();
	for (const r of rows) {
		if (r.name) {
			const key = lower(r.name);
			const arr = map.get(key);
			if (arr) {
				arr.push(r);
			} else {
				map.set(key, [r]);
			}
		}
	}
	return map;
}
export interface FormContentModel {
	readonly own: boolean;
	readonly supplement?: import('./formProperties').SupplementReader;
	records(section: StructSection): readonly Row[];
	complete(section: StructSection): boolean;
	bindingCandidates(check: () => void, kinds?: readonly string[]): Iterable<FormBindingEvidence>;
	pathEvidence(item: Row): FormPathEvidence;
}
/** Raw Java model stays in Data. Section indexes are private, lazy and scoped to this one snapshot. */
export function createFormModel(raw: unknown, own: boolean, supplement?:FormContentModel['supplement']): FormContentModel {
	if (
		!objectMap(raw) ||
		!['items', 'attributes', 'commands', 'parameters', 'events'].every((k) => Array.isArray(raw[k]))
	) {
		throw new TypeError('MD-Sparrow не вернул модель управляемой формы.');
	}
	const canonical = raw,
		cache = new Map<StructSection, Row[]>(),
		invalid = new Set<StructSection>();
	let commandIndex: Map<string, readonly Row[]> | undefined,
		roots: Map<string, readonly Row[]> | undefined,
		columns: Map<string, Map<string, readonly Row[]>> | undefined;
	function visitList(value: unknown, section: StructSection, visit: (v: Obj, i: number) => void) {
		if (value === undefined) {
			return;
		}
		if (!Array.isArray(value)) {
			invalid.add(section);
			return;
		}
		value.forEach((v, i) => {
			if (objectMap(v)) {
				visit(v, i);
			} else {
				invalid.add(section);
			}
		});
	}
	function records(section: StructSection): Row[] {
		const cached = cache.get(section);
		if (cached) {
			return cached;
		}
		const out: Row[] = [],
			counts = new Map<string, number>();
		const add = (key: string, source: Obj, props: Record<string, unknown>) => {
			const r = { ...props, key: numbered(key, counts), source };
			out.push(r);
			return r;
		};
		if (section === 'items' || section === 'attributes') {
			const isItem = section === 'items';
			const visit = (items: unknown, parentKey: string | undefined) => {
				visitList(items, section, (v, i) => {
					const name = names(v.name),
						type = names(v.type),
						id = names(v.id);
					if (!name && !isItem) {
						invalid.add(section);
					}
					const suffix = (isItem ? id : undefined) ?? (name ? lower(name) : String(i));
					const prefix = parentKey ?? (isItem ? 'items' : 'attributes');
					const key =
						prefix +
						'/' +
						idPath(isItem ? (type ?? 'item') : 'attribute', suffix, ...(name && id ? [lower(name)] : []));
					const row = add(key, v, { name, parentKey, ...(isItem ? { type, id } : {}) });
					visit(isItem ? v.items : v.columns, row.key);
				});
			};
			visit(canonical[section], undefined);
		} else if (section === 'events') {
			const events = (evt: unknown, ownerKey: string, ownerKind: 'form' | 'item', ownerName?: string) => {
				visitList(evt, section, (v, i) => {
					const name = names(v.name);
					if (!name) {
						invalid.add(section);
					}
					add(ownerKey + ':event:' + encodeURIComponent(lower(name) || String(i)), v, {
						ownerKey,
						ownerKind,
						ownerName,
						eventName: name,
						name,
					});
				});
			};
			events(canonical.events, 'form', 'form');
			for (const item of records('items')) {
				events(item.source.events, item.key, 'item', item.name);
			}
		} else if (section === 'formProperties') {
			add('form', canonical, {});
		} else {
			visitList(canonical[section], section, (v, i) => {
				const name = names(v.name);
				if (!name) {
					invalid.add(section);
				}
				add(idPath(section, lower(name) || String(i)), v, { name });
			});
		}
		cache.set(section, out);
		return out;
	}
	const complete = (section: StructSection) => {
		records(section);
		return own && !invalid.has(section);
	};
	function* bindingCandidates(check: () => void, kinds?: readonly string[]): Iterable<FormBindingEvidence> {
		const selected = (kind: string) => kinds === undefined || kinds.includes(kind);
		for (const item of selected('localCommand') ? records('items') : []) {
			check();
			const value = obj(item.source.properties).CommandName;
			const ref = names(value);
			const unknown =
				(value !== null && value !== undefined && ref === undefined) ||
				Object.hasOwn(obj(item.source.structuredProperties), 'CommandName') ||
				(!objectMap(item.source.properties) && lower(item.type) === 'button');
			if (!ref && !unknown) {
				continue;
			}
			const m = ref && /^Form\.Command\.([^.]+)$/iu.exec(ref);
			const key = item.key + ':command';
			yield {
				key,
				bindingKey: key,
				ownerKind: 'item',
				ownerName: item.name,
				ownerKey: item.key,
				bindingKind: 'localCommand',
				reference: ref ?? '',
				...(unknown && !ref && { referenceUnknown: true }),
				closed: complete('commands'),
				...(m && { targetPresent: (commandIndex ??= index(records('commands'))).has(lower(m[1])) }),
			};
		}
		for (const cmd of selected('action') ? records('commands') : []) {
			check();
			const action = names(cmd.source.action);
			if (
				!action &&
				(cmd.source.action === undefined || cmd.source.action === null || cmd.source.action === '')
			) {
				continue;
			}
			const key = cmd.key + ':action';
			yield {
				key,
				bindingKey: key,
				ownerKind: 'command',
				ownerKey: cmd.key,
				ownerName: cmd.name,
				bindingKind: 'action',
				reference: action ?? '',
				...(!action && { referenceUnknown: true }),
				closed: own,
			};
		}
		for (const event of selected('event') ? records('events') : []) {
			check();
			const ref = names(event.source.handler);
			if (
				!ref &&
				(event.source.handler === undefined || event.source.handler === null || event.source.handler === '')
			) {
				continue;
			}
			yield {
				key: event.key,
				bindingKey: event.key,
				ownerKind: event.ownerKind === 'item' ? 'item' : 'form',
				ownerKey: String(event.ownerKey),
				ownerName: names(event.ownerName),
				eventName: names(event.eventName),
				bindingKind: 'event',
				reference: ref ?? '',
				...(!ref && { referenceUnknown: true }),
				closed: own,
			};
		}
	}
	function pathEvidence(item: Row): FormPathEvidence {
		const rawPath = names(item.source.dataPath) ?? '',
			seg = rawPath.trim().split('.');
		if (!roots) {
			const all = records('attributes');
			roots = index(all.filter((r) => r.parentKey === undefined));
			const groups = new Map<string, Row[]>();
			for (const r of all) {
				if (typeof r.parentKey === 'string') {
					const g = groups.get(r.parentKey);
					if (g) {
						g.push(r);
					} else {
						groups.set(r.parentKey, [r]);
					}
				}
			}
			columns = new Map([...groups].map(([key, set]) => [key, index(set)]));
		}
		const candidates = roots.get(lower(seg[0])),
			root = candidates?.length === 1 ? candidates[0] : undefined;
		const colCandidates = root ? columns?.get(root.key)?.get(lower(seg[1])) : undefined;
		const column = colCandidates?.length === 1 ? colCandidates[0] : undefined;
		const type = root && typeDescription(root.source.type);
		return {
			key: item.key,
			itemName: item.name,
			rawPath,
			rootsClosed: complete('attributes') && (!candidates || !!root),
			rootFound: !!candidates,
			...(root && type && {
				type,
				dynamicList:
					!!root.source.dynamicList ||
					!!root.source.mainTable ||
					type.types?.some((t) => /(?:^|:)DynamicList$/iu.test(t)) === true,
				columnFound: !!colCandidates,
				...(column && { columnType: typeDescription(column.source.type) }),
			}),
		};
	}
	return { supplement, own, records, complete, bindingCandidates, pathEvidence };
}
