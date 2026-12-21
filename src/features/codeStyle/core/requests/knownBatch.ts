import type { MetadataMember, MetadataTypedAlternative, MetadataValueType } from '../../analysis/metadata/valueTypes';
import type { QueryTableSchema } from '../../analysis/sdbl/queryTableSchema';
import { queryTableMatches } from '../../analysis/sdbl/queryTableSchema';
import { validMetadataRef } from './metadataRequest';
import { SourceDataError } from '../sourceError';
import type { KnownBatchResult, KnownReadItem, KnownReadValue, RequestSource, Resource, SourceValue } from './targetData';

function dense<T>(items: readonly T[], valid: (item: T) => boolean): boolean {
	if (!Array.isArray(items)) { return false; }
	for (const item of items) { if (!valid(item)) { return false; } }
	return true;
}

function validColumn(column: { name: string; nameEn?: string; kind: string }): boolean {
	return typeof column?.name === 'string' && typeof column.kind === 'string' &&
		(column.nameEn === undefined || typeof column.nameEn === 'string');
}

function validSchema(schema: QueryTableSchema): boolean {
	return validColumn(schema) && ['main', 'tabularSection', 'standardTabularSection', 'virtual'].includes(schema.kind) &&
		typeof schema.object === 'string' && typeof schema.objectKind === 'string' && typeof schema.complete === 'boolean' &&
		dense(schema.fields, validColumn) && dense(schema.parameters, validColumn) &&
		(schema.nestedTables === undefined || dense(schema.nestedTables, validSchema));
}

function validType(type: MetadataValueType): boolean {
	return typeof type?.complete === 'boolean' && Array.isArray(type.declaration?.entries) &&
		dense(type.alternatives, item => typeof item?.key === 'string' && typeof item.kind === 'string' && typeof item.name === 'string') &&
		dense(type.incomplete, item => typeof item?.key === 'string' && typeof item.reason === 'string');
}

function validMember(member: MetadataMember): boolean {
	return typeof member?.name === 'string' && typeof member.kind === 'string' && typeof member.origin === 'string' &&
		dense(member.aliases, alias => typeof alias === 'string') && validType(member.type) &&
		(member.rowType === undefined || validType(member.rowType));
}

function validFact(fact: MetadataTypedAlternative, typed: boolean): boolean {
	if (!['present', 'absent', 'unknown', 'not-applicable'].includes(fact?.state)) { return false; }
	return typed && fact.state === 'present' ? !!fact.member && validMember(fact.member) : fact.member === undefined;
}

function isQualifierRecord(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== 'object') { return false; }
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function validQualifierFields(value: unknown, numeric: readonly string[], textual: readonly string[]): boolean {
	if (value === undefined) { return true; }
	return isQualifierRecord(value) && Object.entries(value).every(([key, entry]) =>
		numeric.includes(key) ? entry === undefined || typeof entry === 'number' && Number.isFinite(entry) :
			textual.includes(key) && (entry === undefined || typeof entry === 'string'));
}

function validQueryTypeQualifiers(value: unknown): boolean {
	return isQualifierRecord(value) && Object.entries(value).every(([key, entry]) => {
		switch (key) {
			case 'stringQualifiers': return validQualifierFields(entry, ['length'], ['allowedLength']);
			case 'numberQualifiers': return validQualifierFields(entry, ['digits', 'fractionDigits'], ['allowedSign']);
			case 'dateQualifiers': return validQualifierFields(entry, [], ['dateFractions']);
			default: return false;
		}
	});
}

function validQueryValueType(type: MetadataValueType): boolean {
	if (!validType(type) || typeof type.single !== 'boolean' || typeof type.composite !== 'boolean' || typeof type.mixed !== 'boolean') {
		return false;
	}
	const { entries, types, typeSets, typeIds, ...qualifiers } = type.declaration;
	return [types, typeSets, typeIds].every(names => names === undefined || dense(names, name => typeof name === 'string')) &&
		validQueryTypeQualifiers(qualifiers) && dense(entries, entry => typeof entry?.name === 'string' &&
			typeof entry.canonicalName === 'string' && ['types', 'typeSets', 'typeIds'].includes(entry.part) &&
			['broadReference', 'reference', 'nonReference', 'other', 'opaque', 'unrecognized'].includes(entry.kind) &&
			(entry.definition === undefined || typeof entry.definition?.name === 'string' &&
				['definedType', 'characteristic'].includes(entry.definition.kind))) &&
		type.alternatives.every(({ kind, metadataKind, object, section, queryName, qualifiers }) =>
			['reference', 'object', 'table', 'row', 'primitive', 'null', 'undefined', 'other'].includes(kind) &&
			(metadataKind === undefined || typeof metadataKind === 'string') && (queryName === undefined || typeof queryName === 'string') &&
			(section === undefined || typeof section === 'string') && (!(kind === 'table' || kind === 'row') || !object || !!section) &&
			(qualifiers === undefined || dense(qualifiers, validQueryTypeQualifiers)) &&
			(object === undefined || validMetadataRef(object) && typeof object.kind === 'string' && typeof object.name === 'string' &&
				typeof object.fullName === 'string' && typeof object.displayName === 'string' && typeof object.uri === 'string')) &&
		(type.origins === undefined || dense(type.origins, origin => typeof origin?.name === 'string' &&
			['declaration', 'definition', 'relation', 'expression'].includes(origin.kind)));
}

function validQueryType(value: KnownReadValue): boolean {
	if (!('status' in value)) { return false; }
	if (value.status === 'skipped') { return typeof value.reason === 'string' && Object.keys(value).length === 2; }
	if (value.status !== 'ready' || !('type' in value) ||
		!Object.keys(value).every(key => ['status', 'type', 'complete', 'incomplete'].includes(key))) { return false; }
	const { type, complete, incomplete } = value;
	return validQueryValueType(type) &&
		complete === type.complete && complete === (type.incomplete.length === 0) &&
		(incomplete === undefined || !complete && type.incomplete.some(item => item.key === incomplete?.key && item.reason === incomplete.reason));
}

function validResult(request: KnownReadItem, result: Resource<KnownReadValue>): boolean {
	if (result?.ok === false) {
		return typeof result.code === 'string' && !!result.code && typeof result.message === 'string' && !('value' in result);
	}
	if (result?.ok !== true || 'code' in result || 'message' in result) { return false; }
	const { value } = result;
	if (!value || typeof value !== 'object') { return false; }
	if (request.kind === 'readQueryType') { return validQueryType(value); }
	if (request.kind === 'readQueryTable') {
		if (!('schema' in value) || Object.keys(value).length !== 1) { return false; }
		const { schema } = value;
		return schema === undefined || validSchema(schema) && queryTableMatches(schema, request.name);
	}
	if (!('status' in value)) { return false; }
	if (value.status === 'skipped') { return typeof value.reason === 'string'; }
	if (value.status !== 'ready' || typeof value.complete !== 'boolean') { return false; }
	const { selection } = request;
	if (!selection) { return 'members' in value && dense(value.members, validMember); }
	if (!('select' in value) || value.select !== selection.select) { return false; }
	if (value.select === 'names') { return dense(value.names, name => typeof name === 'string'); }
	if (!Array.isArray(value.fields) || !('names' in selection)) { return false; }
	const missing = new Set(selection.names);
	if (Array.isArray(request.knownNames)) {
		for (const name of request.knownNames) { missing.delete(name); }
	}
	for (const field of value.fields) {
		if (!field || !missing.delete(field.name) || typeof field.complete !== 'boolean' ||
			!Array.isArray(field.alternatives) || field.alternatives.length !== 1 ||
			!validFact(field.alternatives[0], value.select === 'types')) { return false; }
	}
	return !missing.size;
}

function validResponse(requests: readonly KnownReadItem[], response: SourceValue): response is KnownBatchResult {
	if (!response || typeof response !== 'object' || !('kind' in response) || response.kind !== 'knownBatchResult') { return false; }
	const { items, settledOrder } = response;
	const size = requests.length;
	return Array.isArray(items) && items.length === size && Array.isArray(settledOrder) && settledOrder.length === size &&
		new Set(settledOrder).size === size && [...settledOrder].every(i => Number.isInteger(i) && i >= 0 && i < size) &&
		requests.every((request, i) => validResult(request, items[i]));
}

// One explicit group. Callers register promises in their own caches before sending.
export class KnownBatch {
	private readonly items: KnownReadItem[] = [];
	private readonly pending: { resolve(value: KnownReadValue): void; reject(error: unknown): void }[] = [];

	add(item: KnownReadItem): Promise<KnownReadValue> {
		this.items.push(item);
		return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
	}

	async send(source: RequestSource, ruleId: string): Promise<void> {
		if (!this.items.length) { return; }
		try {
			if (this.items.length === 1 && this.items[0].kind === 'readQueryType') {
				this.pending[0].resolve(await source(ruleId, this.items[0]) as KnownReadValue);
				return;
			}
			const response = await source(ruleId, { kind: 'readKnownBatch', items: this.items });
			if (!validResponse(this.items, response)) {
				throw new SourceDataError('workerFailed', 'Некорректный ответ на пакет чтений.');
			}
			for (const i of response.settledOrder) {
				const result = response.items[i];
				if (result.ok) { this.pending[i].resolve(result.value); }
				else { this.pending[i].reject(new SourceDataError(result.code, result.message)); }
			}
		} catch (error) {
			for (const pending of this.pending) { pending.reject(error); }
		}
	}
}
