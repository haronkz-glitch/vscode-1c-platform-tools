import type { FormContextProjection } from '../../contracts/form';
import type { CallExpression } from '../bsl/callFacts';
import type { MetadataTypeDescription, MetadataValueType } from '../metadata/valueTypes';
import type { createFormTypeReads } from './dataPaths';
import { assignmentType, dynamicBareNamesPossible } from './platformFormContext';

type Reads = ReturnType<typeof createFormTypeReads>;
export type Projection = Pick<FormContextProjection, 'attributes' | 'own' | 'rootsComplete' | 'compatibilityMode'>;
type Types = { names: readonly string[]; complete: boolean };
const unknown: Types = { names: [], complete: false };
const known = (name: string): Types => ({ names: [name], complete: true });
const merge = (list: readonly Types[]): Types => ({ names: [...new Set(list.flatMap(t => t.names))], complete: list.length > 0 && list.every(t => t.complete) });
// These conversions apply to attributes in the managed form, not to BSL constructors.
const converted = new Map([['FormDataCollection', 'ValueTable', 'ТаблицаЗначений'], ['FormDataTree', 'ValueTree', 'ДеревоЗначений'],
	['SpreadsheetDocument', 'SpreadsheetDocument', 'ТабличныйДокумент']].flatMap(([value, ...names]) =>
	names.flatMap(n => [n, 'v8:' + n].map(k => [k.toLowerCase(), value] as const))));
// EDT's SpreadsheetDocument is serialized by the released reader as mxl:SpreadsheetDocument.
converted.set('mxl:spreadsheetdocument', 'SpreadsheetDocument');
const primitives = new Set(['String', 'Number', 'Boolean', 'Date', 'Array', 'FixedStructure', 'Structure']);
function directly(name: string): string | undefined {
	if (/^cfg:(?:Information|Calculation|Accumulation|Accounting)RegisterRecordSet\.[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) {
		return 'FormDataStructureAndCollection';
	}
	const ordinary = assignmentType(name);
	return converted.get(name.toLowerCase()) ?? (primitives.has(ordinary) ? ordinary : undefined);
}
function runtime(value: MetadataValueType, formAttribute: boolean): Types {
	const alternatives = value.alternatives.map(a => {
		if (formAttribute && a.kind === 'object' && a.object && ['Catalog', 'Document'].includes(a.object.kind)) { return known('FormDataStructure'); }
		if (a.kind === 'reference' && a.object || a.kind === 'primitive' || a.kind === 'null' || a.kind === 'undefined') {
			return known(assignmentType(a.name));
		}
		const mapped = directly(a.name);
		// Conversion into FormData* is a property of form attributes, not any member returned by metadata.
		return mapped && (formAttribute || mapped === 'SpreadsheetDocument' || primitives.has(mapped)) ? known(mapped) : unknown;
	});
	const result = merge(alternatives);
	return { ...result, complete: value.complete && result.complete };
}
async function rootTypes(desc: MetadataTypeDescription, reads: Reads): Promise<Types> {
	const entries = desc.types ?? [], results: Types[] = [], rest: string[] = [];
	for (const name of entries) {
		const type = directly(name);
		if (type) { results.push(known(type)); } else { rest.push(name); }
	}
	if (rest.length || desc.typeIds?.length || desc.typeSets?.length) {
		const r = await reads.resolveType({ ...desc, types: rest });
		const t = r.status === 'ready' ? runtime(r.type, true) : unknown;
		results.push({ names: t.names, complete: r.status === 'ready' && r.complete && t.complete });
	}
	return merge(results);
}
const special = /^(?:items|элементы|commands|команды|parameters|параметры|этаформа|thisform|параметрывыбора|choiceparameters|модифицированность|modified)$/iu;
export async function argumentType(expr: CallExpression, projection: Projection | undefined, dynamic: boolean, reads: Reads): Promise<Types> {
	if (expr.type === 'value') { return known(expr.name); }
	if (expr.type !== 'path' || !projection?.own || !projection.rootsComplete || special.test(expr.root) ||
		dynamic && dynamicBareNamesPossible(projection.compatibilityMode)) { return unknown; }
	const rows = projection.attributes.filter(r => r.name.toLowerCase() === expr.root.toLowerCase());
	const desc = rows.length === 1 ? rows[0].types : undefined;
	if (!desc) { return unknown; }
	if (!expr.steps.length) { return rootTypes(desc, reads); }
	if ('index' in expr.steps[0]) {
		const root = await rootTypes(desc, reads);
		return expr.steps.length === 1 && root.complete && root.names.length === 1 && root.names[0] === 'FormDataCollection'
			? known('FormDataCollectionItem') : unknown;
	}
	const root = await reads.resolveType(desc);
	if (root.status !== 'ready') { return unknown; }
	let possible: MetadataValueType[] = [root.type], complete = root.complete && root.type.complete;
	for (let i = 0; i < expr.steps.length; i++) {
		const step = expr.steps[i];
		if (!('field' in step)) { return unknown; }
		const results = await reads.resolveStep(possible, step.field);
		const indexed = expr.steps[i + 1] && 'index' in expr.steps[i + 1];
		const last = (indexed ? ++i : i) === expr.steps.length - 1;
		const next = new Set<MetadataValueType>(), terminal: Types[] = [];
		for (const result of results) {
			if (result.status !== 'ready') { complete = false; continue; }
			const resolution = result.member;
			complete &&= resolution.presenceComplete && !!resolution.alternatives.length &&
				!resolution.absent.length && !resolution.unknown.length && !resolution.notApplicable.length;
			for (const present of resolution.present) {
				const m = present.member;
				if (!m) { complete = false; continue; }
				if (m.kind === 'table') {
					// A table on a reference is not a form-data collection of the managed form.
					const owner = present.alternative;
					if (i - Number(!!indexed) !== 0 || owner.kind !== 'object' || !owner.object ||
						!['Catalog','Document'].includes(owner.object.kind)) { complete = false; continue; }
					if (last) { terminal.push(known(indexed ? 'FormDataCollectionItem' : 'FormDataCollection')); }
					else if (indexed && m.rowType) { next.add(m.rowType); complete &&= m.rowType.complete; }
					else { complete = false; }
				} else if (indexed) { complete = false; }
				else if (last) { terminal.push(runtime(m.type, false)); }
				else { next.add(m.type); complete &&= m.type.complete; }
			}
		}
		if (last) { const t = merge(terminal); return { names: t.names, complete: complete && t.complete }; }
		if (!next.size) { return unknown; }
		possible = [...next];
	}
	return unknown;
}
