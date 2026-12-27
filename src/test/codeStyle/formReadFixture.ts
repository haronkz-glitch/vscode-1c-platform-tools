import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function readFormFixtureJson(jar: string, op: string, params: object, jvm: string[] = []) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-style-form-read-'));
	try {
		const file = path.join(dir, 'params.json');
		await fs.writeFile(file, JSON.stringify({ op, ...params }));
		const { stdout } = await exec(process.env.MD_SPARROW_JAVA || 'java', ['-Dstdout.encoding=UTF-8', ...jvm, '-jar', jar, 'read-json', '--params', file]);
		return JSON.parse(stdout);
	} finally { await fs.rm(dir, { recursive: true, force: true }); }
}
