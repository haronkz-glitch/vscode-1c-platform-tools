import fs from 'node:fs/promises';
import { mock } from 'node:test';
import { keyOfPath } from '../../features/codeStyle/core/identity';
import { PreparedProjectSources, sameOrUnderPathKey } from '../../features/codeStyle/sources/project/projectSource';

export function sourceCalls() {
	const roots = mock.method(PreparedProjectSources.prototype, 'trustedRoots');
	const real = mock.method(fs, 'realpath');
	const stat = mock.method(fs, 'stat');
	const last = mock.method(fs, 'lstat');
	const spies = [roots, real, stat, last];
	return {
		roots: (paths?: PreparedProjectSources) => roots.mock.calls.filter(call => !paths || call.this === paths).length,
		real: (file: string) => real.mock.calls.filter(c => keyOfPath(String(c.arguments[0])) === keyOfPath(file)).length,
		stat: (file: string) => stat.mock.calls.filter(c => c.arguments[1]?.bigint && keyOfPath(String(c.arguments[0])) === keyOfPath(file)).length,
		last: (file: string) => last.mock.calls.filter(c => keyOfPath(String(c.arguments[0])) === keyOfPath(file)).length,
		stats: (root: string) => stat.mock.calls.filter(c => c.arguments[1]?.bigint)
			.map(c => keyOfPath(String(c.arguments[0]))).filter(file => sameOrUnderPathKey(file, keyOfPath(root))),
		reset: () => spies.forEach(spy => spy.mock.resetCalls()),
		restore: () => spies.forEach(spy => spy.mock.restore()),
	};
}
