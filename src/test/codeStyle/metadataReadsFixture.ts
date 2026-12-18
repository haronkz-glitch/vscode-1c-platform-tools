import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as configuration from '../../shared/projectConfiguration';
import type { MdSparrowParams } from '../../features/metadata/mdSparrowParams';
import * as cache from '../../features/codeStyle/cache/hostCache';
import * as internal from '../../features/codeStyle/cache/internal';
import * as identity from '../../features/codeStyle/core/identity';
import * as errors from '../../features/codeStyle/core/sourceError';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { loadSubject } from './loadSubject';

export async function metadataReadsFixture(read: (params: MdSparrowParams, options: { cwd: string; token: vscode.CancellationToken }, file: string) =>
	Promise<{ exitCode: number; stdout: string; stderr?: string }>, runtime = async (_context: vscode.ExtensionContext, _root: string) => ({ jarPath: 'test.jar' }),
	supportEnabled = () => true) {
	const { MetadataReads } = await loadSubject<typeof import('../../features/codeStyle/sources/metadata/metadataReads')>('sources/metadata/metadataReads.ts', {
		'node:fs/promises': fs, 'node:os': os, 'node:path': path, vscode, '../../../../shared/projectConfiguration': configuration,
		'../../../metadata/mdSparrowBootstrap': { ensureMdSparrowRuntime: runtime }, '../../../metadata/mdSparrowParams': { supportEnabled },
		'../../../metadata/mdSparrowRunner': { runMdSparrow: async (_runtime: unknown, args: string[], options: { cwd: string; token: vscode.CancellationToken }) => {
			assert.deepEqual(args.slice(0, 2), ['read-json', '--params']);
			const result = await read(JSON.parse(await fs.readFile(args[2], 'utf8')) as MdSparrowParams, options, args[2]);
			return { stderr: '', ...result };
		} },
		'../../cache/hostCache': cache, '../../cache/internal': internal, '../../core/identity': identity,
		'../../core/sourceError': errors, '../freshness/inputs': inputs, '../project/projectSource': projects,
	});
	return MetadataReads;
}
