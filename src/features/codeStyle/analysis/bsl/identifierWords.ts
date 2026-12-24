/** Return an evident Russian first word, not a guessed morphological boundary. */
export function firstIdentifierWord(name: string): string | null {
	if (!/^[А-ЯЁа-яёA-Za-z0-9]+$/u.test(name)) { return null; }
	return /^[А-ЯЁ][а-яё]+(?=$|[А-ЯЁA-Z0-9])/u.exec(name)?.[0] ?? null;
}

/** Case-preserving lexical identifier segments. No dictionary or inferred word boundaries. */
export function identifierWords(name: string): readonly string[] | null {
	// Do not manufacture segments from punctuation or from scripts with no clear CamelCase boundaries.
	if (!/^[А-ЯЁа-яёA-Za-z_][А-ЯЁа-яёA-Za-z0-9_]*$/u.test(name)) { return null; }
	const words = name
		.replace(/([а-яёa-z])([А-ЯЁA-Z])/gu, '$1 $2')
		.replace(/([А-ЯЁA-Z])([А-ЯЁA-Z][а-яёa-z])/gu, '$1 $2')
		.split(/[ _0-9]+/u)
		.filter(Boolean);
	return words.length ? words : null;
}
