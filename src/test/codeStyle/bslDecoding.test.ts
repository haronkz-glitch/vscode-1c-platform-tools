import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { tryDecodeUtf8Bom } from '../../features/codeStyle/sources/bsl/bslDecoding';

const bom = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8Bom = (text: string): Buffer => Buffer.concat([bom, Buffer.from(text)]);
const text = 'Перем Пример; 🙂\r\n\tПерем Ввод;\n\r';
const samples: readonly Uint8Array[] = [
	utf8Bom(text), bom, utf8Bom('\ufeffASCII'), utf8Bom('a\ufeffb'),
	utf8Bom('a\0b'), Buffer.concat([bom, Buffer.from([0xe2, 0x82])]),
	Buffer.concat([bom, Buffer.from([0xff])]), Buffer.from([0xef, 0xbb]),
	Buffer.from(text), Buffer.from('ASCII'), Buffer.alloc(0),
	Buffer.from([0xff, 0xfe, 0x41, 0x00]), Buffer.from([0xfe, 0xff, 0x00, 0x41]),
	Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), Buffer.from([0, 0, 0, 0xff, 0]),
];

async function result(decode: () => Thenable<string> | string): Promise<unknown> {
	try { return { text: await decode() }; }
	catch (error) {
		return error instanceof Error ? { name: error.name, message: error.message } : { error: String(error) };
	}
}

suite('Code Style: BSL decoding', () => {
	test('recognizes only complete UTF-8 BOM text without NUL', () => {
		deepStrictEqual(samples.slice(0, 4).map(tryDecodeUtf8Bom), [text, '', '\ufeffASCII', 'a\ufeffb']);
		deepStrictEqual(samples.slice(4).map(tryDecodeUtf8Bom), Array(samples.length - 4).fill(undefined));
		const offset = Buffer.concat([Buffer.from([0x00]), utf8Bom('offset'), Buffer.from([0xff])]);
		strictEqual(tryDecodeUtf8Bom(offset.subarray(1, offset.length - 1)), 'offset');
	});

	test('matches workspace.decode with encoding settings and an open saved document', async function () {
		this.timeout(20_000);
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bsl-decoding-'));
		const file = vscode.Uri.file(path.join(root, 'module.bsl'));
		const settings = vscode.workspace.getConfiguration('files');
		const target = vscode.ConfigurationTarget.Global;
		const previousEncoding = settings.inspect<string>('encoding')?.globalValue;
		const previousGuess = settings.inspect<boolean>('autoGuessEncoding')?.globalValue;
		const language = vscode.workspace.getConfiguration('files', { uri: file, languageId: 'plaintext' });
		const previousLanguageEncoding = language.inspect<string>('encoding')?.globalLanguageValue;
		const compare = async (bytes: Uint8Array): Promise<void> => {
			const standard = () => vscode.workspace.decode(bytes, { uri: file });
			deepStrictEqual(await result(() => tryDecodeUtf8Bom(bytes) ?? standard()), await result(standard),
				Buffer.from(bytes.subarray(0, 12)).toString('hex'));
		};
		try {
			await fs.writeFile(file.fsPath, 'Open saved text');
			const document = await vscode.workspace.openTextDocument(file);
			await vscode.languages.setTextDocumentLanguage(document, 'plaintext');
			for (const [encoding, guess] of [['utf8', false], ['windows1251', false], ['utf16le', true]] as const) {
				await settings.update('encoding', encoding, target);
				await settings.update('autoGuessEncoding', guess, target);
				for (const bytes of samples) { await compare(bytes); }
			}
			await language.update('encoding', 'utf16be', target, true);
			for (const bytes of samples) { await compare(bytes); }
		} finally {
			await language.update('encoding', previousLanguageEncoding, target, true);
			await settings.update('encoding', previousEncoding, target);
			await settings.update('autoGuessEncoding', previousGuess, target);
			await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
		}
	});
});
