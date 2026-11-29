import { TextDecoder } from 'node:util';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

export function isUtf8BomCandidate(bytes: Uint8Array): boolean {
	return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !bytes.includes(0);
}

export function tryDecodeUtf8Bom(bytes: Uint8Array): string | undefined {
	if (!isUtf8BomCandidate(bytes)) { return undefined; }
	try { return utf8.decode(bytes); }
	catch { return undefined; }
}
