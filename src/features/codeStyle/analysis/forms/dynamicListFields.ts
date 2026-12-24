import type {
	FormCoverage,
	FormDynamicListFact,
	FormDynamicListFieldFact,
	FormPartSelection,
	FormPropertyFact,
} from '../../contracts/form';
import { queryTableObjectKind } from '../../sources/metadata/queries/queryObjectKinds';
import type { FormContentModel, FormRow } from './formModel';
import {
	dynamicListRoot,
	itemKind,
	partialFact,
	fieldType,
	getFormProperty,
	unknownFact,
	type PropertySources,
} from './formProperties';
import { objectMap } from './selection';

type Selection = Extract<FormPartSelection, { section: 'dynamicListFields' }>;
const lower = (s: string) => s.toLowerCase();
const fits = (names: readonly string[] | undefined, s?: string) =>
	!names || (!!s && names.some((n) => lower(n) === lower(s)));
const unique = (s: readonly string[]) => [...new Map(s.map((n) => [lower(n), n])).values()];
const string = (v: unknown) => (typeof v === 'string' ? v : undefined);
const ident = /^[\p{L}_][\p{L}\p{N}_]*$/u;
function mainProfile(table?: string) {
	const parts = table?.split('.');
	if (parts?.length !== 2 || !parts.every((n) => ident.test(n))) {
		return;
	}
	const kind = queryTableObjectKind(parts[0]);
	if (!kind) {
		return;
	}
	return {
		kind: kind.en,
		full: kind.en + '.' + parts[1],
		hasRef: !!kind.ref || kind.en === 'DocumentJournal' || kind.en === 'FilterCriterion',
	};
}
function dataPath(r: FormRow) {
	return string(r.source.dataPath);
}
const group = (t?: string) => ['columngroup', 'usualgroup', 'formgroup', 'group'].includes(itemKind(t));
export function dynamicListPart(model: FormContentModel, p: Selection, sources: PropertySources, check: () => void) {
	const fields: readonly string[] = p.fields ?? ['mainTableReference', 'columns'],
		f = p.filter ?? {};
	const show = (s: string) => fields.includes(s);
	const all = model.records('items'),
		roots = model.records('attributes').filter((r) => !r.parentKey),
		rootsByName = new Map<string, FormRow[]>(),
		children = new Map<string, FormRow[]>(),
		tables = new Map<string, FormRow[]>(),
		unresolvedTables: FormRow[] = [];
	for (const r of roots) {
		if (r.name) {
			const n = lower(r.name),
				a = rootsByName.get(n) ?? [];
			a.push(r);
			rootsByName.set(n, a);
		}
	}
	for (const r of all) {
		check();
		if (r.parentKey) {
			const a = children.get(r.parentKey) ?? [];
			a.push(r);
			children.set(r.parentKey, a);
		}
		const path = dataPath(r);
		if (
			['table', 'formtable'].includes(itemKind(r.type)) &&
			!r.source.attached &&
			(!path || path.includes('~'))
		) {
			unresolvedTables.push(r);
		}
		if (['table', 'formtable'].includes(itemKind(r.type)) && path && ident.test(path) && !r.source.attached) {
			const n = lower(path),
				a = tables.get(n) ?? [];
			a.push(r);
			tables.set(n, a);
		}
	}
	const records: FormDynamicListFact[] = [],
		scoped = new Set<string>(),
		unscoped = new Set<string>();
	const unresolvedItems: Array<{ kind: 'table' | 'column'; key: string }> = [];
	if (
		(show('columns') || show('columnProperties') || f.tableNames) &&
		roots.some((r) => dynamicListRoot(r) && fits(f.attributeNames, r.name))
	) {
		for (const table of unresolvedTables.filter((t) => fits(f.tableNames, t.name))) {
			scoped.add('Не подтверждена связь таблицы формы с реквизитом списка.');
			unresolvedItems.push({ kind: 'table', key: table.key });
			const pending = [...(children.get(table.key) ?? [])];
			while (pending.length) {
				check();
				const col = pending.pop()!;
				if (col.source.attached) {
					continue;
				}
				if (group(col.type)) {
					pending.push(...(children.get(col.key) ?? []));
					continue;
				}
				const path = dataPath(col);
				const field = path?.split('.').at(-1);
				if (fieldType(col.type) && (!path || path.includes('~') || fits(f.fieldNames, field))) {
					unresolvedItems.push({ kind: 'column', key: col.key });
				}
			}
		}
	}
	if (!model.complete('attributes')) {
		unscoped.add('Не подтверждён полный набор реквизитов формы.');
	}
	for (const root of roots) {
		check();
		if (!root.name || !dynamicListRoot(root) || !fits(f.attributeNames, root.name)) {
			continue;
		}
		const attr = root.name,
			same = rootsByName.get(lower(attr))?.length === 1,
			info = objectMap(root.source.dynamicList) ? root.source.dynamicList : {},
			mainTable = string(info.mainTable),
			profile = mainProfile(mainTable);
		if (profile && !fits(f.mainTableKinds, profile.kind)) {
			continue;
		}
		if (!profile && f.mainTableKinds) {
			scoped.add('Вид основной таблицы неизвестен.');
		}
		const pairs = tables.get(lower(attr));
		if (f.tableNames && !pairs?.some((t) => fits(f.tableNames, t.name)) && !model.complete('items')) {
			unscoped.add('Не подтверждён состав таблиц формы.');
		}
		for (const table of pairs?.length ? pairs : [undefined]) {
			if (!fits(f.tableNames, table?.name)) {
				continue;
			}
			const key = JSON.stringify([root.key, table?.key ?? null]),
				byField = new Map<string, FormRow[]>(),
				unresolvedColumnKeys = new Set<string>(),
				names: string[] = [];
			let closed = !!table && same && model.complete('items') && model.complete('attributes');
			const wantCols = show('columns') || show('columnProperties');
			function collect(parent: string) {
				for (const r of children.get(parent) ?? []) {
					check();
					if (r.source.attached) {
						continue;
					}
					if (group(r.type)) {
						collect(r.key);
						continue;
					}
					if (!fieldType(r.type)) {
						continue;
					}
					const path = dataPath(r),
						seg = path?.split('.');
					if (!path || path.includes('~')) {
						unresolvedColumnKeys.add(r.key);
						closed = false;
						continue;
					}
					if (seg?.length !== 2 || !fits([attr], seg[0]) || !ident.test(seg[1])) {
						continue;
					}
					const n = lower(seg[1]),
						a = byField.get(n) ?? [];
					a.push(r);
					byField.set(n, a);
					names.push(seg[1]);
				}
			}
			if (table && (wantCols || !f.fieldNames)) {
				collect(table.key);
			}
			const wantPaths =
				show('dataProperties') && fits(f.dataPropertyNames, 'UseAlways') && !!f.dataPropertyNames?.length;
			const paths =
				wantPaths && same ? getFormProperty('attribute', root, 'UseAlwaysPaths', sources) : undefined;
			const list =
				paths?.state === 'present' && Array.isArray(paths.value)
					? (paths.value as readonly string[])
					: undefined;
			if (wantPaths && !list) {
				scoped.add('Не подтверждены настройки полей реквизита списка.');
			}
			const referenced =
				list
					?.filter((s) => s.split('.').length === 2 && fits([attr], s.split('.')[0]))
					.map((s) => s.split('.')[1]) ?? [];
			const columns = unique(f.fieldNames ?? [...names, ...referenced]).map(
				(name): FormDynamicListFieldFact => {
					const candidates = byField.get(lower(name)) ?? [];
					const cols = same ? candidates : [];
					const unresolved = [
						...new Set([...unresolvedColumnKeys, ...(!same ? candidates.map((c) => c.key) : [])]),
					];
					return {
						name,
						...(wantCols && unresolved.length && { unresolvedColumnKeys: unresolved }),
						...(wantCols && {
							columnsState: cols.length ? 'present' : closed ? 'missing' : 'unknown',
							columns: cols.map((r) => ({
								key: r.key,
								name: r.name,
								...(show('columnProperties') && {
									propertyFacts: (f.columnPropertyNames ?? []).map((n) =>
										getFormProperty('item', r, n, sources),
									),
								}),
							})),
						}),
						...(show('dataProperties') && {
							dataProperties: (f.dataPropertyNames ?? []).map(
								(n): FormPropertyFact =>
									lower(n) === 'usealways' && list
										? { name: 'UseAlways', state: 'present', value: fits(referenced, name) }
										: unknownFact(n),
							),
						}),
					};
				},
			);
			const reference = !show('mainTableReference')
				? undefined
				: !same || !profile
					? 'unknown'
					: profile.hasRef
						? sources.reference(profile.full)
						: 'absent';
			const attributes = show('attributeProperties')
				? (f.attributePropertyNames ?? []).map((n) => getFormProperty('attribute', root, n, sources))
				: undefined;
			if (
				reference === 'unknown' ||
				attributes?.some(partialFact) ||
				columns.some(
					(c) =>
						(table && c.columnsState === 'unknown') ||
						c.dataProperties?.some(partialFact) ||
						c.columns?.some((col) => col.propertyFacts?.some(partialFact)),
				)
			) {
				scoped.add('Часть запрошенных свойств списка не подтверждена.');
			}
			records.push({
				key,
				attributeKey: root.key,
				attributeName: attr,
				...(table && { tableKey: table.key, tableName: table.name }),
				mainTable,
				mainTableKind: profile?.kind,
				...(typeof info.customQuery === 'boolean' && { customQuery: info.customQuery }),
				...(reference && { mainTableReference: reference }),
				...(attributes && { attributeProperties: attributes }),
				fields: columns,
			});
		}
	}
	const reasons = [...scoped, ...unscoped],
		complete = !reasons.length;
	const coverage: FormCoverage = {
		complete,
		status: complete ? 'ready' : 'partial',
		scope: p.filter ? 'filtered' : 'full',
		reasons,
		unscopedReasons: [...unscoped],
		...(unresolvedItems.length && { unresolvedItems }),
	};
	return { section: p.section, records, coverage };
}
