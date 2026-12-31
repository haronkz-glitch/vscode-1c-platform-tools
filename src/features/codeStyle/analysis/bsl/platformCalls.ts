import { metadataIdentifier } from '../../core/metadata/metadataPropertySelection';
import type { BslToken } from './types';
import type { CallSite, Side } from './callFacts';
import { signatures, type Signature } from './platformSignatures';
import { appendGroup } from './orderedGroups';

/** Small managed-form global context profile. The call index must separately prove target and side. */
const unary = { kind: 'unaryFunction', side: 'both' } as const;
const methods = new Map<string, { kind: PlatformCall['kind']; side: 'client' | 'server' | 'both' }>([
	['getfunctionaloption', { kind: 'functionalOption', side: 'server' }],
	['получитьфункциональнуюопцию', { kind: 'functionalOption', side: 'server' }],
	['showquerybox', { kind: 'queryBox', side: 'client' }],
	['показатьвопрос', { kind: 'queryBox', side: 'client' }],
	['valueisfilled', unary], ['значениезаполнено', unary],
	['typeof', unary], ['типзнч', unary],
	['string', unary], ['строка', unary],
] as const);

export type PlatformCall =
	| { readonly kind: 'functionalOption'; readonly optionName?: string }
	| { readonly kind: 'queryBox' }
	| { readonly kind: 'unaryFunction' };

export function platformMethod(name: string) { return methods.get(name.toLowerCase()); }

export interface PlatformTarget {
	owner: string;
	name: string;
	side: Signature[3];
	max: number;
	required: readonly number[];
	result?: string;
	since?: number;
	indirect: boolean;
}

// The shared BSL projections keep their existing opt-in subset above. These signatures
// prove a direct call in a form, separately from its argument or assignment types.
const types = new Map<string, string>(), globals = new Map<string, PlatformTarget[]>();
const members = new Map<string, PlatformTarget[]>();
const versionedMembers = new Set<string>();
const indirect = new Set(['OpenForm', 'GetForm', 'OpenValueAsync', 'GetFromTempStorage', 'PutToTempStorage',
	'DeleteFromTempStorage', 'GetFile', 'GetFiles', 'PutFile', 'PutFiles', 'PutFileToServerAsync', 'BeginGettingFiles',
	'BeginPutFile', 'BeginPuttingFiles', 'GetChoiceData', 'GetURL', 'GotoURL', 'PredefinedValue']);
for (const [owner, russian, entries] of signatures) {
	const extension = owner.endsWith('Object');
	if (!extension && owner !== 'Global') {
		for (const alias of [owner, russian]) { types.set(alias.toLowerCase(), owner); }
	}
	for (const [ru, name, , side, max, required, result, since] of entries) {
		const target = { owner, name, side, max, required, result, since, indirect: extension || indirect.has(name) };
		for (const alias of new Set([ru.toLowerCase(), name.toLowerCase()])) {
			if (owner === 'Global' || owner === 'ClientApplicationForm' || extension) { appendGroup(globals, alias, target); }
			if (owner !== 'Global' && !extension) { appendGroup(members, owner + '.' + alias, target); }
			if (since && owner !== 'Global') { versionedMembers.add(alias); }
		}
	}
}
export const platformType = (name: string) => types.get(name.toLowerCase());
export const globalTargets = (name: string) => globals.get(name.toLowerCase());
export const memberTargets = (owner: string, name: string) => members.get(owner + '.' + name.toLowerCase());
export const memberNeedsMode = (name: string) => versionedMembers.has(name.toLowerCase());

export function platformTarget(targets: readonly PlatformTarget[] | undefined,
	site: CallSite, side: Side, compatibility?: number): PlatformTarget | undefined {
	if (site.ambiguousArguments || !targets?.length) { return; }
	const applicable = targets.filter(t => {
		if (t.side !== 'both' && t.side !== side || t.since && (compatibility === undefined || compatibility < t.since)) { return false; }
		if (site.argumentCount > t.max || !t.required.every(n => site.args.some(a => a.index === n - 1))) { return false; }
		if (t.max === Infinity && site.args.length !== site.argumentCount) { return false; }
		if (t.name === 'OpenForm') {
			const first = site.args[0]?.expression;
			if (first?.type === 'path' && /^(?:этаформа|thisform|этотобъект|thisobject)$/iu.test(first.root) &&
				!first.steps.length && t.max !== 2) { return false; }
			if (first?.type === 'value' && (first.name !== 'String' || t.max !== 8)) { return false; }
			if (first?.type !== 'value' && site.argumentCount > 2) { return false; }
		}
		return true;
	});
	const first = applicable[0];
	if (!first || applicable.some(t => t.indirect !== first.indirect)) { return; }
	return applicable.every(t => t.result === first.result) ? first : { ...first, result: undefined };
}

/** Decode a single BSL literal, not a concatenation, path or expression. */
export function metadataNameLiteral(token?: BslToken): string | undefined {
	if (token?.kind !== 'string' || !/^"(?:[^"]|"")*"$/u.test(token.text)) { return; }
	const value = token.text.slice(1, -1).replaceAll('""', '"');
	return metadataIdentifier.test(value) ? value : undefined;
}
