import { strictEqual } from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { tryDecodeUtf8Bom } from '../../features/codeStyle/sources/bsl/bslDecoding';

const bom = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8Bom = (text: string): Buffer => Buffer.concat([bom, Buffer.from(text)]);
const text = 'Перем Пример; 🙂\r\n\tПерем Ввод;\n\r';
const samples: readonly Uint8Array[] = [utf8Bom(text), bom, utf8Bom('\ufeffASCII'), utf8Bom('a\ufeffb')];

suite('Code Style: BSL decoding', () => {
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
			const decoded = tryDecodeUtf8Bom(bytes);
			strictEqual(typeof decoded, 'string');
			strictEqual(decoded, await vscode.workspace.decode(bytes, { uri: file }),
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
