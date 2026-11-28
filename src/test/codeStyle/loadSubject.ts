import * as fs from 'node:fs/promises';
import { compileFunction } from 'node:vm';
import * as ts from 'typescript';
import { fixturePath } from '../fixtures/helpers/fixturePath';
/** Keep the subject unchanged while replacing explicit external module boundaries. */
export async function loadSubject<T>(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}): Promise<T> {
	const source = await fs.readFile(fixturePath('..', '..', 'features', 'codeStyle', file), 'utf8');
	const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
	const exports = {};
	const execute = compileFunction(compiled, ['require', 'exports', ...Object.keys(globals)], { filename: file });
	execute((id: string) => {
		if (!(id in dependencies)) {
			throw new Error('Неожиданная зависимость: ' + id);
		}
		return dependencies[id];
	}, exports, ...Object.values(globals));
	return exports as T;
}
