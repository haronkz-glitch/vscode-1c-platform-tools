import * as path from 'node:path';
import { keyOfPath } from '../core/identity';

const oid = '[0-9a-f]{40}(?:[0-9a-f]{24})?';
const headOid = new RegExp(`^${oid}(?![\\s\\S])`);
const controlOrSpace = /[\x00-\x20\x7f]/;
const submodule = '(?:N\\.\\.\\.|S[.C][.M][.U])';
const mode = '[0-7]{6}';
const ordinary = new RegExp(`^1 ([.MTAD]{2}) ${submodule} ${mode} ${mode} ${mode} ${oid} ${oid} `);
const unmerged = new RegExp(`^u (DD|AU|UD|UA|DU|AA|UU) ${submodule} ${mode} ${mode} ${mode} ${mode} ${oid} ${oid} ${oid} `);

export interface GitStatusEntry {
	readonly path: string;
	readonly possiblyDeleted: boolean;
}

function malformedStatus(): Error {
	return new Error('Некорректный вывод git status --porcelain=v2.');
}

export function parseGitStatus(output: string, root: string): {
	readonly branch: string;
	readonly head: string;
	readonly entries: ReadonlyMap<string, GitStatusEntry>;
} {
	if (!output.endsWith('\0')) { throw malformedStatus(); }
	const records = output.split('\0');
	records.pop();
	let branch: string | undefined;
	let head: string | undefined;
	const entries = new Map<string, GitStatusEntry>();
	for (const record of records) {
		if (record.startsWith('# branch.oid ')) {
			const value = record.slice('# branch.oid '.length);
			if (head !== undefined || (value !== '(initial)' && !headOid.test(value))) { throw malformedStatus(); }
			head = value;
			continue;
		}
		if (record.startsWith('# branch.head ')) {
			const value = record.slice('# branch.head '.length);
			if (branch !== undefined || !value || controlOrSpace.test(value)) { throw malformedStatus(); }
			branch = value;
			continue;
		}
		if (record.startsWith('# branch.upstream ')) {
			const value = record.slice('# branch.upstream '.length);
			if (!value || controlOrSpace.test(value)) { throw malformedStatus(); }
			continue;
		}
		if (record.startsWith('# branch.ab ')) {
			if (!/^# branch\.ab \+(?:\d+|\?) -(?:\d+|\?)(?![\s\S])/.test(record)) { throw malformedStatus(); }
			continue;
		}
		if (/^# branch\.[a-z][a-z0-9.-]* [^\r\n]+(?![\s\S])/.test(record)) { continue; }
		if (/^# stash \d+(?![\s\S])/.test(record)) { continue; }
		if (record.startsWith('! ') && record.length > 2) { continue; }

		let file: string;
		let possiblyDeleted = false;
		if (record.startsWith('? ')) {
			file = record.slice(2);
		} else {
			const fields = (record.startsWith('u ') ? unmerged : ordinary).exec(record);
			if (!fields) { throw malformedStatus(); }
			file = record.slice(fields[0].length);
			possiblyDeleted = fields[1].includes('D');
		}
		const resolved = path.resolve(root, file);
		const relative = path.relative(root, resolved);
		if (!relative || path.parse(file).root || path.isAbsolute(relative)
			|| relative === '..' || relative.startsWith(`..${path.sep}`)) {
			throw malformedStatus();
		}
		const key = keyOfPath(resolved);
		entries.set(key, { path: resolved, possiblyDeleted: possiblyDeleted || entries.get(key)?.possiblyDeleted === true });
	}
	if (head === undefined || branch === undefined) { throw malformedStatus(); }
	return { branch, head, entries };
}
