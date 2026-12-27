import type { BslReceiverAlternative } from '../../contracts/bslFlow';
import type { MetadataIncomplete, MetadataResolvedMemberResult, MetadataValueType } from '../../contracts/metadata';
import type { MetadataObjectIdentity } from '../../contracts/targets';

export interface ObjectValue {
	mode: 'ref' | 'object' | 'section' | 'row';
	kind: string;
	name: string;
	section?: string;
	object?: MetadataObjectIdentity;
	type?: MetadataValueType;
	rowType?: MetadataValueType;
}

/** Keep the exact metadata snapshots accepted by resolveMember and resolveType. */
export function receiverAlternative(value: ObjectValue, receiverType?: MetadataValueType,
	result?: MetadataResolvedMemberResult, missing?: MetadataIncomplete): BslReceiverAlternative {
	const { mode, kind, name, section } = value;
	const representation = mode === 'ref' ? 'reference' : mode === 'section' ? 'table' : mode;
	const matches = receiverType?.alternatives.filter(a => a.kind === representation &&
		a.object?.kind === kind && a.object.name.toLowerCase() === name.toLowerCase() &&
		(!value.object || a.object.sourceKey === value.object.sourceKey && a.object.targetKey === value.object.targetKey) &&
		(!section || a.section?.toLowerCase() === section.toLowerCase()));
	const match = matches?.length === 1 ? matches[0] : undefined;
	const identity = value.object ?? match?.object;
	const resolution = result?.status === 'ready' ? result.member : undefined;
	const alternatives = match && resolution?.alternatives.filter(entry => entry.alternative.key === match.key);
	const entry = alternatives?.length === 1 ? alternatives[0] : undefined;
	const confirmed = resolution?.presenceComplete && entry && (entry.state !== 'present' || entry.member);
	const reasons = new Map<string, MetadataIncomplete>();
	const add = (reason?: MetadataIncomplete) => { if (reason) { reasons.set(reason.key, reason); } };
	add(missing);
	receiverType?.incomplete.forEach(add);
	add(result?.status === 'skipped' ? { key: 'metadata-member-unknown', reason: result.reason } : result?.incomplete);
	add(entry?.incomplete);
	resolution?.type.incomplete.forEach(add);
	return {
		mode, object: { kind, name, ...(section && { section }),
			...(identity && { sourceKey: identity.sourceKey, targetKey: identity.targetKey, ...(identity.view && { view: identity.view }) }) },
		state: mode === 'section' ? 'not-applicable' : confirmed ? entry.state : 'unknown',
		...(receiverType && { receiverType }), ...(resolution && { resolution }),
		...(reasons.size && { reasons: [...reasons.values()] }),
	};
}
