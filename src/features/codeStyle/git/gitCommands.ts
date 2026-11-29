import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';

interface GitExtension {
	readonly enabled: boolean;
	getAPI(version: 1): { readonly git?: { readonly path?: string } };
}

const QUERY_TIMEOUT_MS = 10_000;
export const STATUS_TIMEOUT_MS = 60_000;

export class GitUnavailableError extends Error {}
export class GitCommandError extends Error {
	constructor(readonly exitCode: number | null, message: string) {
		super(message);
	}
}

function gitExecutables(): string[] {
	let detected: string | undefined;
	try {
		const extension = vscode.extensions.getExtension<GitExtension>('vscode.git')?.exports;
		detected = extension?.enabled ? extension.getAPI(1).git?.path : undefined;
	} catch {
		// Built-in Git may still be initializing.
	}
	const configured = vscode.workspace.getConfiguration('git').inspect<string | string[]>('path')?.globalValue;
	const candidates = [detected, ...(Array.isArray(configured) ? configured : [configured])];
	return [...new Set([...candidates.filter((file): file is string => typeof file === 'string' && path.isAbsolute(file)), 'git'])];
}

function runGitProcess(file: string, args: string[], signal: AbortSignal, timeoutMs: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			shell: false,
			windowsHide: true,
			signal,
			killSignal: 'SIGKILL',
			stdio: ['ignore', 'pipe', 'pipe'],
			env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let failure: Error | undefined;
		const timeout = setTimeout(() => {
			failure = new Error(`Истекло время ожидания Git (${timeoutMs / 1000} с).`);
			child.kill('SIGKILL');
			child.stdout.destroy();
			child.stderr.destroy();
		}, timeoutMs);
		child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
		child.once('error', error => { failure ??= error; });
		child.once('close', code => {
			clearTimeout(timeout);
			if (failure) {
				reject(failure);
			} else if (code !== 0) {
				reject(new GitCommandError(code, Buffer.concat(stderr).toString('utf8').trim() || `Git завершился с кодом ${code}.`));
			} else {
				try {
					resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(stdout)));
				} catch (error) {
					reject(error);
				}
			}
		});
	});
}

export async function runGit(root: string, args: readonly string[], signal: AbortSignal, timeoutMs = QUERY_TIMEOUT_MS): Promise<string> {
	if (!isWorkspaceTrusted()) { throw new GitUnavailableError(WORKSPACE_TRUST_REQUIRED); }
	for (const file of gitExecutables()) {
		signal.throwIfAborted();
		try {
			return await runGitProcess(file, ['-C', root, ...args], signal, timeoutMs);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES') { throw error; }
		}
	}
	throw new GitUnavailableError('Исполняемый файл Git недоступен.');
}

/** Git prints a line terminator after the value, which may itself contain whitespace. */
export function gitLine(output: string): string {
	if (!output.endsWith('\n') || output.length === 1 || output.includes('\0')) {
		throw new Error('Некорректный ответ Git.');
	}
	return output.slice(0, -1);
}
