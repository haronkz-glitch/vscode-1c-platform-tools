import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import treeSitter = require('web-tree-sitter');

let runtimeReady = false;
let languagePromise: Promise<treeSitter.Language> | undefined;

export async function createSdblParser(): Promise<treeSitter.Parser> {
	const language = await (languagePromise ??= loadLanguage().catch(error => {
		languagePromise = undefined;
		throw error;
	}));
	return new treeSitter.Parser().setLanguage(language);
}

async function loadLanguage(): Promise<treeSitter.Language> {
	let outDir = __dirname;
	while (path.basename(outDir) !== 'out') {
		const parent = path.dirname(outDir);
		if (parent === outDir) {
			throw new Error(`Cannot locate Code Style SDBL resources from ${__dirname}`);
		}
		outDir = parent;
	}
	const directory = path.join(outDir, 'codeStyle', 'sdbl');
	if (!runtimeReady) {
		const wasmBinary = await readFile(path.join(directory, 'web-tree-sitter.wasm'));
		await treeSitter.Parser.init({ wasmBinary });
		runtimeReady = true;
	}
	const language = await treeSitter.Language.load(path.join(directory, 'tree-sitter-sdbl.wasm'));
	if (language.abiVersion < treeSitter.MIN_COMPATIBLE_VERSION || language.abiVersion > treeSitter.LANGUAGE_VERSION) {
		throw new Error(`Incompatible SDBL grammar ABI version ${language.abiVersion}`);
	}
	return language;
}
