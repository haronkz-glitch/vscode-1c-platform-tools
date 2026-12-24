import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';

// Only the OS child is controlled. Production queue, resident protocol,
// crash retries, jarIdentity and stop/idle are all exercised unchanged.
export class Child extends EventEmitter {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly stdin = new PassThrough();
	readonly commands: { id: number; args: string[] }[] = [];
	readonly cancelledIds: number[] = [];
	killed = false;
	shutdown = false;
	closed = false;
	constructor(readonly pid: number) {
		super();
		this.stdin.on('data', data => {
			const row = JSON.parse(String(data));
			if (row.args) { this.commands.push(row); }
			if (row.cancel) { this.cancelledIds.push(row.id); }
			if (row.shutdown) { this.shutdown = true; }
		});
	}
	kill() { this.killed = true; return true; }
	ready() { this.stdout.write('{"ready":true,"protocol":1}\n'); }
	answer(code = 0, closing = false) {
		const row = this.commands.at(-1)!;
		this.stdout.write(JSON.stringify({ id: row.id, exitCode: code, stdout: row.args[2], closing }) + '\n');
	}
	close(code = 0) {
		if (!this.closed) { this.closed = true; this.emit('close', code, null); }
	}
}

export function turn() { return new Promise<void>(resolve => setImmediate(resolve)); }
export async function until(check: () => unknown) {
	const deadline = Date.now() + 4000;
	while (!check()) { if (Date.now() >= deadline) { assert.fail('Expected child event'); } await turn(); }
}

type Payload = { op: string; objectXml?: string; objectXmls?: string[]; lang?: string; schemaVersion?: string; ignoreSupport?: boolean };
type Command = { child: Child; file: string; payload: Payload; reply(stdout: string, stderr?: string, exitCode?: number): void };

/** Real Data transport and temporary params files. Only OS-level Java is replaced. */
export async function schemaTransport() {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-schema-batch-'));
	const runtime = { java: 'fixture-java', jarPath: path.join(dir, 'fixture.jar'), javaVersion: 25, releaseTag: 'fixture' };
	await fs.writeFile(runtime.jarPath, 'fixture');
	const children: Child[] = [], commands: Command[] = [];
	const spawn = mock.method(require('node:child_process'), 'spawn', () => {
		const child = new Child(100 + children.length);
		children.push(child);
		child.stdin.on('data', data => {
			const { id, args } = JSON.parse(String(data));
			if (!args) { return; }
			assert.deepEqual(args.slice(0, 2), ['read-json', '--params']);
			const file = args[2];
			commands.push({ child, file, payload: JSON.parse(readFileSync(file, 'utf8')),
				reply(stdout, stderr = '', exitCode = 0) {
					child.stdout.write(JSON.stringify({ id, stdout, stderr, exitCode }) + '\n');
				} });
		});
		setImmediate(() => child.ready());
		return child;
	});
	const reads = new DataReads(async () => {});
	return { dir, runtime, reads, children, commands,
		next: async (index: number) => { await until(() => commands.length > index); return commands[index]; },
		clean: async () => {
			try {
				const stopped = reads.stop('now');
				for (const child of children) { child.close(); }
				await stopped;
			} finally { reads.dispose(); spawn.mock.restore(); await fs.rm(dir, { recursive: true, force: true }); }
		},
	};
}
