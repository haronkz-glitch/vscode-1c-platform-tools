import { queryTableObjectKind } from '../../sources/metadata/queries/queryObjectKinds';
import type { MetadataObjectIdentity } from '../../contracts/targets';
import type {
	MetadataAlternativeKind, MetadataDeclarationKind, MetadataDeclaredType, MetadataIncomplete, MetadataMember,
	MetadataMemberAlternative, MetadataMemberResolution, MetadataTypeAlternative, MetadataTypeComposition,
	MetadataTypeDeclaration, MetadataTypeDescription, MetadataValueType,
} from './valueTypes';

const referenceFamilies = [
	'Catalog', 'Document', 'ExchangePlan', 'BusinessProcess', 'BusinessProcessRoutePoint', 'ChartOfCalculationTypes',
	'Task', 'ChartOfCharacteristicTypes', 'ChartOfAccounts', 'Enum', 'DocumentJournal',
];
const referenceKinds = new Map(referenceFamilies.map(kind => [kind.toLowerCase() + 'ref', kind]));
const objectKinds = new Map([...referenceFamilies, 'DataProcessor', 'Report'].map(kind => [kind.toLowerCase() + 'object', kind]));
// An independent information register exposes a record manager, not a generated "...Object" type.
const recordManagerKind = 'InformationRegister';
const recordManagerFamily = recordManagerKind + 'RecordManager';
const objectFamily = (kind: string) => kind === recordManagerKind ? recordManagerFamily : kind + 'Object';
const objectKindFor = (family: string) => family === recordManagerFamily.toLowerCase() ? recordManagerKind : objectKinds.get(family);
const otherKinds = new Set([
	...referenceFamilies.map(kind => kind.toLowerCase() + 'manager'),
	...['Information', 'Accumulation', 'Accounting', 'Calculation'].map(kind => kind.toLowerCase() + 'registerrecordset'),
]);
const names = new Map<string, string>();
for (const [canonical, ...aliases] of [
	['xs:string', 'String', 'Строка'], ['xs:decimal', 'Number', 'Число'], ['xs:boolean', 'Boolean', 'Булево'],
	['xs:dateTime', 'Date', 'Дата'], ['v8:UUID', 'UUID', 'UniqueIdentifier', 'УникальныйИдентификатор'],
	['v8:ValueStorage', 'ValueStorage', 'ХранилищеЗначения'], ['xs:base64Binary'],
	['v8:Type', 'Type', 'Тип'],
	['v8:Null', 'Null', 'cfg:Null'], ['v8:Undefined', 'Undefined', 'cfg:Undefined', 'Неопределено'],
	['cfg:AnyIBRef', 'AnyRef', 'AnyIBRef', 'cfg:AnyRef', 'ЛюбаяСсылка'],
]) {
	for (const name of [canonical, ...aliases]) { names.set(name.toLowerCase(), canonical); }
}
const definitionKinds = new Map([
	['definedtype', 'DefinedType'], ['определяемыйтип', 'DefinedType'], ['characteristic', 'Characteristic'], ['характеристика', 'Characteristic'],
]);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;
export const incompleteType = (key: string, reason: string): MetadataIncomplete => ({ key, reason });
export const unknownType = incompleteType('type-unknown', 'Описание типа значения недоступно.');
export const unknownMember = incompleteType('member-unknown', 'Наличие члена или его тип не подтверждены.');

export function typeRecord(value: unknown): Readonly<Record<string, unknown>> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function typeDescription(value: unknown): MetadataTypeDescription {
	const raw = typeRecord(value);
	const description: { -readonly [P in keyof MetadataTypeDescription]?: MetadataTypeDescription[P] } = {};
	for (const part of ['types', 'typeSets', 'typeIds'] as const) {
		const values = raw[part];
		if (Array.isArray(values)) { description[part] = values.filter((name): name is string => typeof name === 'string' && !!name.trim()); }
	}
	const strings = typeRecord(raw.stringQualifiers), numbers = typeRecord(raw.numberQualifiers), dates = typeRecord(raw.dateQualifiers);
	const quantity = (value: unknown) => {
		const number = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
		return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
	};
	const text = (value: unknown) => typeof value === 'string' ? value : undefined;
	const length = quantity(strings.length), allowedLength = text(strings.allowedLength);
	if (length !== undefined || allowedLength !== undefined) {
		description.stringQualifiers = { length, allowedLength };
	}
	const digits = quantity(numbers.digits), fractionDigits = quantity(numbers.fractionDigits), allowedSign = text(numbers.allowedSign);
	if (digits !== undefined || fractionDigits !== undefined || allowedSign !== undefined) {
		description.numberQualifiers = { digits, fractionDigits, allowedSign };
	}
	const dateFractions = text(dates.dateFractions);
	if (dateFractions !== undefined) { description.dateQualifiers = { dateFractions }; }
	return description;
}

export function typeCompositions(raw: unknown): MetadataTypeComposition[] {
	if (!Array.isArray(raw)) { return []; }
	return raw.flatMap(value => {
		const record = typeRecord(value);
		return typeof record.source === 'string' && record.source.trim() ? [{ source: record.source, ...typeDescription(record) }] : [];
	});
}

export function typeName(name: string): { canonicalName: string; kind: MetadataDeclarationKind; definition?: MetadataDeclaredType['definition'] } {
	const canonical = names.get(name.toLowerCase());
	if (canonical) {
		return { canonicalName: canonical, kind: canonical === 'cfg:AnyIBRef' ? 'broadReference' :
			['v8:Undefined', 'xs:base64Binary', 'v8:Type'].includes(canonical) ? 'other' : 'nonReference' };
	}
	const [family, ...parts] = name.replace(/^cfg:/iu, '').split('.');
	if (parts.some(part => !part || /\s/u.test(part))) { return { canonicalName: name, kind: 'unrecognized' }; }
	const lower = family.toLowerCase();
	const ref = referenceKinds.get(lower);
	if (ref) {
		return { canonicalName: `cfg:${ref}Ref${parts.length ? '.' + parts.join('.') : ''}`, kind:
			ref === 'Enum' || ref === 'DocumentJournal' ? 'other' : parts.length ? 'reference' : 'broadReference' };
	}
	const object = objectKindFor(lower);
	if (object) { return { canonicalName: `cfg:${objectFamily(object)}${parts.length ? '.' + parts.join('.') : ''}`, kind: 'other' }; }
	const definition = definitionKinds.get(lower);
	if (definition && parts.length) {
		const name = parts.join('.');
		return { canonicalName: `cfg:${definition}.${name}`, kind: 'opaque',
			definition: { kind: definition === 'DefinedType' ? 'definedType' : 'characteristic', name } };
	}
	if (uuid.test(name)) { return { canonicalName: name.toLowerCase(), kind: 'opaque' }; }
	return { canonicalName: name, kind: otherKinds.has(lower) ? 'other' : 'unrecognized' };
}

export function declareType(description: MetadataTypeDescription): MetadataTypeDeclaration {
	const names = new Map<string, MetadataDeclaredType>();
	for (const part of ['types', 'typeSets', 'typeIds'] as const) {
		for (const name of description[part] ?? []) {
			const entry = part === 'typeIds' ? { canonicalName: name.toLowerCase(), kind: 'opaque' as const } : typeName(name);
			const key = (part === 'typeIds' ? 'id:' : '') + entry.canonicalName.toLowerCase();
			const previous = names.get(key);
			if (!previous) { names.set(key, { ...entry, name, part }); }
			else if (part === 'typeSets' && previous.kind === 'unrecognized') { names.set(key, { ...previous, part }); }
		}
	}
	return { ...typeDescription(description), entries: [...names.values()] };
}

export function valueType(
	declaration = declareType({}), alternatives: readonly MetadataTypeAlternative[] = [], incomplete: readonly MetadataIncomplete[] = [],
): MetadataValueType {
	const byKey = new Map<string, MetadataTypeAlternative>();
	for (const value of alternatives) {
		const prior = byKey.get(value.key);
		if (!prior) { byKey.set(value.key, value); }
		else if (value.qualifiers?.length) {
			const qualifiers = [...new Map([...prior.qualifiers ?? [], ...value.qualifiers]
				.map(item => [JSON.stringify(item), item])).values()];
			byKey.set(value.key, { ...prior, qualifiers });
		}
	}
	const known = [...byKey.values()];
	const reasons = [...new Map(incomplete.map(value => [value.key, value])).values()];
	const values = known.filter(({ kind }) => kind !== 'null' && kind !== 'undefined');
	const complete = reasons.length === 0;
	return { declaration, alternatives: known, complete, incomplete: reasons, single: complete && known.length === 1,
		composite: values.length > 1, mixed: values.some(value => value.kind === 'reference') && values.some(value => value.kind !== 'reference') };
}

export function unionTypes(types: readonly MetadataValueType[], extra: readonly MetadataIncomplete[] = []): MetadataValueType {
	if (types.length === 1 && !extra.length) { return types[0]; }
	const type = valueType(undefined, types.flatMap(type => type.alternatives), [...types.flatMap(type => type.incomplete), ...extra]);
	const origins = [...new Map(types.flatMap(type => type.origins ?? []).map(origin => [JSON.stringify(origin), origin])).values()];
	return origins.length ? { ...type, origins } : type;
}

export function objectType(kind: 'reference' | 'object' | 'table' | 'row', object: MetadataObjectIdentity, section?: string): MetadataTypeAlternative {
	const name = kind === 'reference' ? `cfg:${object.kind}Ref.${object.name}` : kind === 'object' ?
		`cfg:${objectFamily(object.kind)}.${object.name}` : `${object.fullName}.${section}`;
	return { key: `${kind}:${object.targetKey}${object.view ? ':' + object.view : ''}${section ? ':' + section.toLowerCase() : ''}`, kind, name, object,
		metadataKind: object.kind, ...(kind === 'reference' && { queryName: object.displayName }), ...(section && { section }) };
}

export function supportsObjectRepresentation(kind: 'reference' | 'object', object: MetadataObjectIdentity): boolean {
	return kind === 'reference' ? referenceKinds.has(object.kind.toLowerCase() + 'ref') : objectKinds.has(object.kind.toLowerCase() + 'object');
}

export interface MetadataTypeLookup {
	identity?(kind: string, name: string): Promise<MetadataObjectIdentity | undefined>;
	enumerate?(kind?: string): Promise<{ readonly objects: readonly MetadataObjectIdentity[]; readonly complete: boolean }>;
	definition?(name: string): Promise<(MetadataTypeDescription & { compositions?: readonly MetadataTypeComposition[] }) | undefined>;
	embeddedDefinition?(name: string, nested: boolean): Promise<MetadataTypeDescription | undefined>;
	checkCancellation?(): void;
}

function compositionIndex(compositions: readonly MetadataTypeComposition[]) {
	const local = new Map<string, readonly MetadataTypeComposition[]>();
	for (const value of compositions) {
		const key = typeName(value.source).canonicalName.toLowerCase();
		const definitions = local.get(key) ?? [];
		if (!definitions.some(definition => describesSameType(definition, value))) { local.set(key, [...definitions, value]); }
	}
	return local;
}

export async function resolveValueType(
	description: MetadataTypeDescription, lookup: MetadataTypeLookup = {}, compositions: readonly MetadataTypeComposition[] = [],
): Promise<MetadataValueType> {
	const declarations = declareType(description);
	const alternatives: MetadataTypeAlternative[] = [];
	const incomplete: MetadataIncomplete[] = [];
	const origins: NonNullable<MetadataValueType['origins']>[number][] = [];
	const local = compositionIndex(compositions);
	const active = new Set<string>(), expanded = new Set<string>();
	const visit = async (declaration: MetadataTypeDeclaration, nested?: ReturnType<typeof compositionIndex>): Promise<void> => {
		const { entries, stringQualifiers, numberQualifiers, dateQualifiers } = declaration;
		if (!entries.length) { incomplete.push(unknownType); }
		for (const entry of entries) {
			lookup.checkCancellation?.();
			const name = entry.canonicalName;
			const key = name.toLowerCase();
			const id = entry.part === 'typeIds';
			const qualifiers = name === 'xs:string' && stringQualifiers ? { stringQualifiers } :
				name === 'xs:decimal' && numberQualifiers ? { numberQualifiers } : name === 'xs:dateTime' && dateQualifiers ? { dateQualifiers } : undefined;
			const identity = (id ? 'id:' : 'name:') + key + (qualifiers ? JSON.stringify(qualifiers) : '');
			if (active.has(identity)) { incomplete.push(incompleteType(`type-cycle:${key}`, 'Обнаружен цикл определений типа.')); continue; }
			if (expanded.has(identity)) { continue; }
			active.add(identity);
			const [family, ...parts] = name.replace(/^cfg:/iu, '').split('.');
			const lower = family.toLowerCase();
			const ref = referenceKinds.get(lower), object = objectKindFor(lower);
			const objectName = parts.join('.');
			if (entry.kind === 'opaque') {
				let definitions: readonly MetadataTypeDescription[] = entry.definition || id && uuid.test(key) ? local.get(key) ?? nested?.get(key) ?? [] : [];
				if (definitions.length && entry.definition) {
					const effective = await lookup.embeddedDefinition?.(name, !!nested && !local.has(key));
					if (effective) { definitions = [effective]; }
				}
				const exported = definitions.length || id || !entry.definition ? undefined : await lookup.definition?.(name);
				const available = exported ? [exported] : definitions;
				if (available.length) {
					origins.push({ kind: 'definition', name });
					const children = exported?.compositions ? compositionIndex(exported.compositions) : nested;
					for (const definition of available) { await visit(declareType(definition), children); }
					if (available.length > 1) {
						incomplete.push(incompleteType(`type-conflict:${key}`, 'Определения типа противоречат друг другу.'));
					}
				}
				if (!available.length) {
					incomplete.push(incompleteType(`${id ? 'type-id' : entry.definition ? 'type-definition' : 'type-object-uuid'}:${key}`,
						id ? 'Схема не подтверждает состав для идентификатора типа.' : entry.definition ?
							'Состав определения типа недоступен.' : 'UUID объекта не определяет вид порождённого типа.'));
				}
			} else if (entry.kind === 'broadReference' || ref && !objectName) {
				const result = await lookup.enumerate?.(ref);
				for (const object of result?.objects ?? []) {
					if (referenceFamilies.includes(object.kind)) { alternatives.push(objectType('reference', object)); }
				}
				if (!result?.complete) { incomplete.push(incompleteType(`type-set:${key}`, 'Состав обобщённого ссылочного типа не подтверждён.')); }
			} else if ((ref || object) && objectName) {
				const metadataKind = ref ?? object!;
				const identity = await lookup.identity?.(metadataKind, objectName);
				const kind = ref ? 'reference' : 'object';
				if (identity) { alternatives.push(objectType(kind, identity)); }
				else {
					const prefix = ref && queryTableObjectKind(metadataKind)?.ru;
					alternatives.push({ key, kind, name, metadataKind, ...(prefix && { queryName: prefix + '.' + objectName }) });
					if (lookup.identity) { incomplete.push(incompleteType(`type-object:${key}`, 'Объект, обозначенный типом, не подтверждён.')); }
				}
			} else if (entry.kind === 'nonReference' || entry.kind === 'other') {
				const kind: MetadataAlternativeKind = name === 'v8:Null' ? 'null' : name === 'v8:Undefined' ? 'undefined' :
					entry.kind === 'nonReference' ? 'primitive' : 'other';
				alternatives.push({ key, kind, name, ...(qualifiers && { qualifiers: [qualifiers] }) });
			} else { incomplete.push(incompleteType(`type-name:${key}`, 'Имя типа значения не распознано.')); }
			active.delete(identity);
			expanded.add(identity);
		}
	};
	await visit(declarations);
	const type = valueType(declarations, alternatives, incomplete);
	return origins.length ? { ...type, origins } : type;
}

function describesSameType(left: MetadataTypeDescription, right: MetadataTypeDescription): boolean {
	const normalized = (description: MetadataTypeDescription) => {
		const { entries, stringQualifiers, numberQualifiers, dateQualifiers } = declareType(description);
		return JSON.stringify([entries.map(entry => [(entry.part === 'typeIds' ? 'id' : 'name'), entry.canonicalName.toLowerCase()].join(':')).sort(),
			stringQualifiers, numberQualifiers, dateQualifiers]);
	};
	return normalized(left) === normalized(right);
}

export function referenceTable(alternative: MetadataTypeAlternative): readonly string[] | undefined {
	if (alternative.kind !== 'reference' || !alternative.metadataKind) { return undefined; }
	const kind = queryTableObjectKind(alternative.metadataKind);
	const name = alternative.object?.name ?? alternative.name.split('.').slice(1).join('.');
	return kind && name ? [kind.ru, name] : undefined;
}

export function memberResolution(name: string, input: MetadataValueType, alternatives: readonly MetadataMemberAlternative[]): MetadataMemberResolution {
	const present = alternatives.filter(value => value.state === 'present');
	const absent = alternatives.filter(value => value.state === 'absent');
	const unknown = alternatives.filter(value => value.state === 'unknown');
	const notApplicable = alternatives.filter(value => value.state === 'not-applicable');
	const presenceComplete = input.complete && unknown.length === 0;
	const reasons = unknown.flatMap(({ incomplete }) => incomplete ? [incomplete] : []);
	const result = unionTypes(present.map(value => value.member!.type), [
		...input.incomplete, ...reasons, ...(!presenceComplete && !input.incomplete.length && !reasons.length ? [unknownMember] : []),
	]);
	return { name, alternatives, present, absent, unknown, notApplicable, presenceComplete, typeComplete: result.complete, type: result };
}

export function matchMember(members: readonly MetadataMember[], name: string): MetadataMember | null | undefined {
	const key = name.toLowerCase();
	const matches = members.filter(member => member.name.toLowerCase() === key || member.aliases.some(alias => alias.toLowerCase() === key));
	return matches.length > 1 ? null : matches[0];
}
