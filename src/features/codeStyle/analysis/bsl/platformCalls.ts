import { metadataIdentifier } from '../../core/metadata/metadataPropertySelection';
import type { BslToken } from './types';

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

/** Decode a single BSL literal, not a concatenation, path or expression. */
export function metadataNameLiteral(token?: BslToken): string | undefined {
	if (token?.kind !== 'string' || !/^"(?:[^"]|"")*"$/u.test(token.text)) { return; }
	const value = token.text.slice(1, -1).replaceAll('""', '"');
	return metadataIdentifier.test(value) ? value : undefined;
}
