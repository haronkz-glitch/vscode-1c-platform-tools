import * as assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { analyzeWords, createWordAnalyzer, verifyDictionary } from '../../features/codeStyle/analysis/morphology/analyzeWords';

const check = () => {};

suite('Code Style #104: dictionary-only morphology', () => {
	test('real packaged OpenCorpora: all exact POS, е/ё, name readings and unknown words', async () => {
		const inputs = ['Загрузка', 'Заполнение', 'Загрузить', 'Пересчитать', 'Печь', 'Вести',
			'Пересчет', 'Пересчёт', 'Москва', 'крокозябрищаы', 'XML', 'ЗАГРУЗКА', 'Загрузка'];
		const r = await analyzeWords(inputs, check);
		assert.deepEqual(r.map(f => f.word), inputs);
		assert.deepEqual(r.map(f => f.partsOfSpeech), [
			['NOUN'], ['NOUN'], ['INFN'], ['INFN'], ['INFN', 'NOUN'], ['INFN', 'NOUN'],
			['NOUN'], ['NOUN'], ['NOUN'], [], [], ['NOUN'], ['NOUN'],
		]);
		assert.deepEqual(r.map(f => f.status), ['known', 'known', 'known', 'known', 'ambiguous',
			'ambiguous', 'known', 'known', 'known', 'unknown', 'unknown', 'known', 'known']);
		assert.equal(r[8].hasSpecialNounReading, true);
		assert.equal(r[0].hasSpecialNounReading, false);
		assert.ok(Object.isFrozen(r) && Object.isFrozen(r[0]) && Object.isFrozen(r[0].partsOfSpeech));
	});

	test('lazy init: invalid or empty inputs do not load, simultaneous consumers reuse one lookup and all dictionary tags', async () => {
		let inits = 0, calls = 0;
		const words = createWordAnalyzer(async () => {
			inits++;
			return (_word, options) => {
				calls++;
				assert.deepEqual(options, { parsers: ['Dictionary'], ignoreCase: true, typos: 0, stutter: 0,
					forceParse: false, normalizeScore: false, replacements: { 'е': 'ё' } });
				return [
					{ parser: 'Dictionary', typosCnt: 0, stutterCnt: 0, tag: { POS: 'NOUN', Abbr: true } },
					{ parser: 'Dictionary', tag: { POS: 'INFN' } },
					{ parser: 'Dictionary', typosCnt: 1, tag: { POS: 'ADJF' } },
					{ parser: 'Dictionary', stutterCnt: 1, tag: { POS: 'ADJF' } },
					{ parser: 'Predictor', tag: { POS: 'ADJF' } },
				];
			};
		});
		assert.deepEqual(await words([], check), []);
		assert.deepEqual((await words(['%', 'Word', 'слово1'], check)).map(f => [f.word, f.status]),
			[['%', 'unknown'], ['Word', 'unknown'], ['слово1', 'unknown']]);
		assert.equal(inits, 0);
		const [a, b] = await Promise.all([words(['Тест'], check), words(['тест', 'ТЕСТ'], check)]);
		assert.equal(inits, 1);
		assert.equal(calls, 1);
		assert.equal(a[0].hasSpecialNounReading, true);
		assert.deepEqual(a[0].partsOfSpeech, ['INFN', 'NOUN']);
		assert.deepEqual(b.map(f => f.word), ['тест', 'ТЕСТ']);
	});

	test('unknown POS is conservative even when another dictionary reading is known', async () => {
		const words = createWordAnalyzer(async () => () => [
			{ parser: 'Dictionary', tag: { POS: 'NOUN', Name: true } },
			{ parser: 'Dictionary', tag: { POS: 'UNKN' } },
		]);
		const [fact] = await words(['Тест'], check);
		assert.equal(fact.status, 'unknown');
		assert.equal(fact.hasSpecialNounReading, true);
	});

	test('FIFO memo retains unknown words, distinguishes е/ё, never exceeds 4096 keys', async () => {
		let calls = 0;
		const words = createWordAnalyzer(async () => () => { calls++; return []; });
		const keys = Array.from({length: 4096}, (_, index) => String.fromCharCode(
			1072 + (index & 31), 1072 + ((index >> 5) & 31), 1072 + ((index >> 10) & 31)));
		await words(keys, check);
		assert.equal(calls, 4096);
		await words([keys[0].toUpperCase(), keys[4095]], check);
		assert.equal(calls, 4096);
		await words(['ёж', 'еж', keys[4095]], check);
		assert.equal(calls, 4098);
		await words([keys[0]], check);
		assert.equal(calls, 4099);
	});

	test('missing or damaged dictionary resources reject before asynchronous Az parsing', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'task104-morphology-'));
		try {
			await assert.rejects(verifyDictionary(directory), /ENOENT/);
			await writeFile(path.join(directory, 'grammemes.json'), '{');
			await assert.rejects(verifyDictionary(directory), /Invalid Code Style morphology resource: grammemes.json/);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test('cancel before initialization and during shared initialization; a rejected init is not retried', async () => {
		let inits = 0, lookups = 0;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const words = createWordAnalyzer(async () => { inits++; await gate; return () => { lookups++; return []; }; });
		let cancelled = true;
		const cancel = () => { if (cancelled) { throw Error('cancelled'); } };
		await assert.rejects(words(['Тест'], cancel), /cancelled/);
		assert.equal(inits, 0);
		cancelled = false;
		const first = words(['Тест'], cancel);
		const second = words(['Тест'], check);
		cancelled = true;
		release();
		await assert.rejects(first, /cancelled/);
		assert.equal((await second)[0].status, 'unknown');
		assert.equal(inits, 1);
		assert.equal(lookups, 1);
		let failures = 0;
		const broken = createWordAnalyzer(async () => { failures++; throw Error('dictionary missing'); });
		await assert.rejects(broken(['Тест'], check), /dictionary missing/);
		await assert.rejects(broken(['Другой'], check), /dictionary missing/);
		assert.equal(failures, 1);
	});
});

