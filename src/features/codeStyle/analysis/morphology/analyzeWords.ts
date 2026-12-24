import * as path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { WordFacts } from '../../contracts/bslNames';

const dictionaryOptions = {
	parsers: ['Dictionary'], ignoreCase: true, typos: 0, stutter: 0,
	forceParse: false, normalizeScore: false, replacements: { 'е': 'ё' },
} as const;

interface AzTag {
	readonly POS?: unknown;
	readonly [grammeme: string]: unknown;
}
interface AzParse {
	readonly parser?: string;
	readonly typosCnt?: number;
	readonly stutterCnt?: number;
	readonly tag?: AzTag;
}
type Morph = (word: string, options: typeof dictionaryOptions) => readonly AzParse[];
interface Az {
	readonly Morph: Morph & {
		init(directory: string, callback: (error: Error | null, morph: Morph) => void): void;
	};
}

const knownParts = new Set(['NOUN', 'ADJF', 'ADJS', 'COMP', 'VERB', 'INFN', 'PRTF', 'PRTS',
	'GRND', 'NUMR', 'ADVB', 'NPRO', 'PRED', 'PREP', 'CONJ', 'PRCL', 'INTJ']);
const specialNounGrammemes = ['Name', 'Surn', 'Patr', 'Geox', 'Orgn', 'Trad', 'Abbr'];
const russianWord = /^[а-яё]+$/iu;
type Reading = Omit<WordFacts, 'word'>;
const unknown: Reading = Object.freeze({
	status: 'unknown', partsOfSpeech: Object.freeze([]), hasSpecialNounReading: false,
});

function reading(morph: Morph, word: string): Reading {
	const parts = new Set<string>();
	let hasSpecialNounReading = false, unknownPart = false;
	for (const parse of morph(word, dictionaryOptions)) {
		if (parse.parser !== 'Dictionary' || parse.typosCnt || parse.stutterCnt) { continue; }
		const pos = parse.tag?.POS;
		if (typeof pos !== 'string' || !knownParts.has(pos)) { unknownPart = true; continue; }
		parts.add(pos);
		if (pos === 'NOUN' && specialNounGrammemes.some(g => parse.tag?.[g] === true)) {
			hasSpecialNounReading = true;
		}
	}
	return Object.freeze({
		status: unknownPart || !parts.size ? 'unknown' : parts.size === 1 ? 'known' : 'ambiguous',
		partsOfSpeech: Object.freeze([...parts].sort()), hasSpecialNounReading,
	});
}

/** A single lazy dictionary and bounded FIFO memo, scoped to its owning worker.
 * The injectable loader also permits isolated tests of initialization and cancellation.
 */
export function createWordAnalyzer(load: () => Promise<Morph>) {
	let ready: Promise<Morph> | undefined;
	let memo: Map<string, Reading> | undefined;
	return async (words: readonly string[], checkCancellation: () => void): Promise<readonly WordFacts[]> => {
		checkCancellation();
		const records: WordFacts[] = [];
		let morph: Morph | undefined;
		for (const word of words) {
			checkCancellation();
			let fact = unknown;
			if (russianWord.test(word)) {
				const key = word.toLowerCase();
				memo ??= new Map();
				const found = memo.get(key);
				if (found) {
					fact = found;
				} else {
					// A rejected init stays rejected until the worker restarts.
					morph ??= await (ready ??= Promise.resolve().then(load));
					checkCancellation();
					// An overlapping consumer may already have calculated the same word.
					fact = memo.get(key) ?? reading(morph, key);
					if (!memo.has(key)) {
						if (memo.size === 4096) { memo.delete(memo.keys().next().value!); }
						memo.set(key, fact);
					}
				}
			}
			records.push(Object.freeze({ word, ...fact }));
		}
		checkCancellation();
		return Object.freeze(records);
	};
}


// SHA-256 of the eleven dictionary resources supplied by the exact az@0.2.3 npm package.
const dictionaryHashes = {
	'grammemes.json': '4fa6b4d806693a613e86ceb7615e96b443f756d8134ec58323d9b9eee6aac31d',
	'gramtab-opencorpora-ext.json': '8c335a2c0aae483230e3cdc22de3a3bba55b7d147ba3da4540418b3abf4f73d8',
	'gramtab-opencorpora-int.json': '94e953a08c6a2cc8de9b396b096f441fcc5291f3ab3c43f9adfff57c289b04d6',
	'meta.json': '1173a75242cea6f4544f7399fa0f14496726f9f07d5f7636fbb12a35e9053eb2',
	'p_t_given_w.intdawg': '359a4ee4d6bdfb9752080e919ff4b99b2a2bdc87d5c8de9fb6af3e73fac5e908',
	'paradigms.array': 'd8e26bda48129a8da09232ad5e45d211174fed8801dd838ed682ba17b6e65cfc',
	'prediction-suffixes-0.dawg': 'd76953a94cf1da1d2c17eccb30e741a814547b1a9f84a977cfaa1baf3db30670',
	'prediction-suffixes-1.dawg': '7a2f3206c59fc9c43012edfcea08f46a68e9da9db05d360ba284bb3bb258b275',
	'prediction-suffixes-2.dawg': '4d1cddfe88f65cb11c85bcc1b30c65b3e26fec1f46c10772d9edf6f41e216922',
	'suffixes.json': '0da6775148d875e7f1c5e97d4320915b6159142d702ea92ac83c257e676672fd',
	'words.dawg': 'b4c5ea5632e2d80eaf316f85f2177c8a28b74484c6efdb70d9cc1bf36848f182',
} as const;

/** Detect damaged files before Az's asynchronous JSON/binary readers run. */
export async function verifyDictionary(directory: string): Promise<void> {
	for (const [name, sha256] of Object.entries(dictionaryHashes)) {
		const content = await readFile(path.join(directory, name));
		if (createHash('sha256').update(content).digest('hex') !== sha256) {
			throw new Error(`Invalid Code Style morphology resource: ${name}`);
		}
	}
}

async function loadDictionary(): Promise<Morph> {
	let outDir = __dirname;
	while (path.basename(outDir) !== 'out') {
		const parent = path.dirname(outDir);
		if (parent === outDir) { throw new Error(`Cannot locate Code Style morphology resources from ${__dirname}`); }
		outDir = parent;
	}
	const directory = path.join(outDir, 'codeStyle', 'morphology', 'dicts');
	await verifyDictionary(directory);
	// Lazy static require lets esbuild include the runtime; only external dictionary files need copying.
	const az = require('az') as Az;
	return new Promise<Morph>((resolve, reject) => az.Morph.init(directory,
		(error, morph) => error ? reject(error) : resolve(morph)));
}

export const analyzeWords = createWordAnalyzer(loadDictionary);

