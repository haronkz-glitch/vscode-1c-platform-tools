import type { CancellationToken } from 'vscode';
import type { FormPropertyFact } from '../../contracts/form';
import type { FormRow } from './formModel';
import { objectMap } from './selection';

import { typeDescription } from '../metadata/resolveTypes';

export function dynamicListRoot(row: FormRow): boolean {
	return (
		!row.parentKey &&
		(!!row.source.dynamicList ||
			!!typeDescription(row.source.type)?.types?.some((n) => /^(?:cfg:|v8:)?DynamicList$/iu.test(n)))
	);
}
/** The EDT reader can retain the namespace prefix on a type without an explicit layout subtype. */
export const itemKind = (type?: string) => (type ?? '').split(':').at(-1)!.toLowerCase();
const formFields = new Set(
	'InputField LabelField CheckBoxField RadioButtonField PictureField CalendarField ProgressBarField TrackBarField TextDocumentField SpreadsheetDocumentField HTMLDocumentField FormattedDocumentField GraphicalSchemaField ChartField DendrogramField GeographicalSchemaField PlannerField PeriodField GanttChartField PDFDocumentField RepresentableDocumentField FormField'
		.toLowerCase()
		.split(' '),
);
export type PropertyScope = 'item' | 'attribute';
export type PropertySnapshot = Readonly<
	Record<PropertyScope, ReadonlyMap<string, ReadonlyMap<string, FormPropertyFact>>>
>;
export type SupplementReader = (token: CancellationToken) => Promise<PropertySnapshot>;
export interface PropertySources {
	supplement(scope: PropertyScope, row: FormRow, name: string): FormPropertyFact;
	reference(name: string): 'present' | 'unknown';
}
export const unknownFact = (name: string, reason = 'Значение свойства не подтверждено.'): FormPropertyFact => ({
	name,
	state: 'unknown',
	reason,
});
export function fieldType(type?: string): boolean {
	return formFields.has(itemKind(type));
}
export function partialFact(f: FormPropertyFact): boolean {
	return (
		f.state === 'unknown' ||
		(f.state === 'present' &&
			typeof f.value === 'object' &&
			'common' in f.value &&
			(f.value.common === 'unknown' || f.value.hasOverrides === 'unknown'))
	);
}
const itemStrings = [
	'Width',
	'Height',
	'Title',
	'ShowTitle',
	'TitleLocation',
	'Group',
	'Representation',
	'HorizontalStretch',
	'VerticalStretch',
	'ChoicePresentation',
];
const itemBooleans = ['Visible', 'Enabled', 'ReadOnly'];
export const noPropertySources: PropertySources = {
	supplement: (_s, _r, n) => unknownFact(n),
	reference: () => 'unknown',
};
export function getFormProperty(
	scope: PropertyScope,
	row: FormRow,
	asked: string,
	sources: PropertySources,
): FormPropertyFact {
	const strings = scope === 'item' ? itemStrings : ['Title'],
		bools = scope === 'item' ? itemBooleans : ['Main', 'SavedData'];
	const lower = asked.toLowerCase();
	const semantic = scope === 'item' ? 'UserVisible' : 'UseAlwaysPaths';
	if (lower === semantic.toLowerCase()) {
		if (scope === 'attribute' && !dynamicListRoot(row)) {
			return unknownFact(semantic);
		}
		return sources.supplement(scope, row, semantic);
	}
	const canonical = [...strings, ...bools].find((s) => s.toLowerCase() === lower);
	const bag = scope === 'item' && objectMap(row.source.properties) ? row.source.properties : {};
	const matching = Object.keys(bag).filter((s) => s.toLowerCase() === lower);
	if (matching.length > 1) {
		return unknownFact(canonical ?? asked);
	}
	const explicit = bag[matching[0]];
	if (canonical) {
		const v = row.source[canonical[0].toLowerCase() + canonical.slice(1)];
		if (
			typeof v === (bools.includes(canonical) ? 'boolean' : 'string') &&
			(typeof v === 'boolean' || typeof v === 'string')
		) {
			return explicit !== undefined && String(explicit) !== String(v)
				? unknownFact(canonical)
				: { name: canonical, state: 'present', value: v };
		}
	}
	return typeof explicit === 'string'
		? { name: canonical ?? matching[0], state: 'present', value: explicit }
		: unknownFact(canonical ?? asked);
}

const pair = (name: string, id?: string) => JSON.stringify([name.toLowerCase(), id ?? '']);
export const attributeIdentity = (name: string) => name.toLowerCase();
export const itemIdentity = (parent: string, name: string, id?: string) => parent + '/' + pair(name, id);
