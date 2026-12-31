import type { FormContextAssignmentFact } from '../../contracts/form';
import type { MetadataTypeDescription } from '../metadata/valueTypes';
import { typeName } from '../metadata/resolveTypes';

type Context = FormContextAssignmentFact['context'];
interface PlatformMember {
	readonly id: string;
	readonly ru: string;
	readonly type: string;
	readonly access: 'read-only' | 'read-write';
	readonly contexts: readonly Context[];
	readonly objectFamilies?: readonly string[];
	readonly sincePatch?: number;
}

const contextual = ['client', 'server', 'client-server-context'] as const;
// 1C Syntax Assistant, exported at comol/1chelp@a54466c, catalog1649/catalog1890.
// ChoiceParameters10505/07/09/11/13 are extension *properties*, not form opening parameters.
const members: readonly PlatformMember[] = [
	{ id: 'ChoiceParameters', ru: 'ПараметрыВыбора', type: 'FixedStructure', access: 'read-write',
		contexts: contextual, sincePatch: 6,
		objectFamilies: ['CatalogObject', 'DocumentObject', 'ChartOfCharacteristicTypesObject', 'BusinessProcessObject', 'TaskObject'] },
	// ClientApplicationForm/properties/Modified7208.html.
	{ id: 'Modified', ru: 'Модифицированность', type: 'Boolean', access: 'read-write', contexts: contextual },
	// ClientApplicationForm/properties/Parameters7209.html. The property is FormDataStructure,
	// not an ordinary Structure. Task 100 only diagnoses the verified server assignment.
	{ id: 'Parameters', ru: 'Параметры', type: 'FormDataStructure', access: 'read-only', contexts: ['server'] },
];

const byName = new Map(members.flatMap(member =>
	[member.id, member.ru].map(alias => [alias.toLowerCase(), member] as const)));

export const needsFormCompatibility = (names: readonly string[]) =>
	names.some(name => byName.get(name.toLowerCase())?.sincePatch !== undefined);

/** Positive infinity = DontUse on a supported contemporary platform, not its product version. */
export function compatibilityPatch(mode?: string): number | undefined {
	// MD-Sparrow rev.1 can use the schema spelling or the Java enum constant spelling.
	if (mode === 'DontUse' || mode === 'DONT_USE') { return Infinity; }
	const m = /^(?:Version|VERSION_)(\d+)_(\d+)(?:_(\d+))?$/u.exec(mode ?? '');
	if (!m) { return undefined; }
	const [, major, minor, patch] = m;
	if (+major !== 8 || +minor !== 3) { return +major > 8 || (+major === 8 && +minor > 3) ? Infinity : -1; }
	return patch === undefined ? undefined : Number(patch);
}
export const dynamicBareNamesPossible = (mode?: string) => (compatibilityPatch(mode) ?? -1) <= 10;

type MainType = { readonly types?: MetadataTypeDescription };
/** Positive/negative/unknown applicability is distinct from the catalog not listing a name. */
export function platformFormMember(
	name: string, context: Context, mode: string | undefined, mainCertain: boolean, main?: MainType,
): PlatformMember | 'unknown' | undefined {
	const member = byName.get(name.toLowerCase());
	if (!member) { return undefined; }
	if (!member.contexts.includes(context)) { return 'unknown'; }
	if (!member.objectFamilies) { return member; }
	const patch = compatibilityPatch(mode);
	if (patch !== undefined && patch < member.sincePatch!) { return undefined; }
	if (!mainCertain) { return 'unknown'; }
	if (!main) { return undefined; }
	const description = main.types;
	if (!description || description.typeIds?.length || description.typeSets?.length || description.types?.length !== 1) {
		return 'unknown';
	}
	const mainType = typeName(description.types[0]).canonicalName;
	if (/^(?:(?:v8|cfg):)?(?:DynamicList|ДинамическийСписок)$/iu.test(mainType)) { return undefined; }
	const family = /^cfg:([A-Za-z]+Object)\.[^.\s]+$/u.exec(mainType)?.[1];
	if (!family || !member.objectFamilies.includes(family) || patch === undefined) { return 'unknown'; }
	return member;
}

const primitiveTypes = new Map([
	['xs:boolean', 'Boolean'], ['xs:string', 'String'], ['xs:dateTime', 'Date'], ['xs:decimal', 'Number'],
]);
const collectionTypes = new Map([
	['Array', 'Массив'], ['Structure', 'Структура'], ['FixedStructure', 'ФиксированнаяСтруктура'],
	['FormDataStructure', 'ДанныеФормыСтруктура'],
].flatMap(([en, ru]) => [en, ru].flatMap(n => [n.toLowerCase(), 'v8:' + n.toLowerCase()]).map(n => [n, en] as const)));

/** Expose one type spelling, regardless of the schema namespace or RU/EN source. */
export function assignmentType(name: string): string {
	const type = typeName(name).canonicalName;
	return primitiveTypes.get(type) ?? collectionTypes.get(type.toLowerCase()) ?? type;
}

/** One observed strict write (issue #100); never extrapolate property conversion to data-bound attributes. */
export function writeCompatibility(
	targetKind: 'form-attribute' | 'platform-property', expected: readonly string[] | undefined, rhs?: string,
): FormContextAssignmentFact['compatibility'] {
	if (!rhs || !expected?.length) { return 'unknown'; }
	if (expected.includes(rhs)) { return 'compatible'; }
	if (targetKind === 'platform-property' && rhs === 'Array' && expected.every(t => t === 'FixedStructure')) {
		return 'incompatible';
	}
	return 'unknown';
}
