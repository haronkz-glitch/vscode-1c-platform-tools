import type { MetadataTypeDescription } from '../../../analysis/metadata/valueTypes';
import { validLength } from '../../../core/metadata/metadataPropertySelection';

type Properties = Readonly<Record<string, unknown>>;

export function standardLength(value: unknown): number | undefined {
	return validLength(value) ? Number(value) : undefined;
}

export function numberingType(alias: 'Code' | 'Number', properties: Properties): MetadataTypeDescription {
	const [type, raw, allowedLength] = alias === 'Code'
		? [properties.codeType, properties.codeLength, properties.codeAllowedLength]
		: [properties.numberType, properties.numberLength, properties.numberAllowedLength];
	const length = standardLength(raw);
	if (!length) { return {}; }
	if (type === 'STRING') {
		return { types: ['xs:string'], stringQualifiers: { length, ...(typeof allowedLength === 'string' && { allowedLength }) } };
	}
	if (type === 'NUMBER') { return { types: ['xs:decimal'], numberQualifiers: { digits: length, fractionDigits: 0 } }; }
	return {};
}
