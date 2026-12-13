import { version } from '../../../../../package.json';

export const PLATFORM_TOOLS_VERSION = version;

function components(value: unknown, allowRevision: boolean): number[] | undefined {
	if (typeof value !== 'string') { return undefined; }
	const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rev([1-9]\d*))?$/.exec(value);
	if (!match || (!allowRevision && match[4])) { return undefined; }
	const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0)];
	return parts.every(Number.isSafeInteger) ? parts : undefined;
}

export function validRuleVersion(value: unknown): boolean {
	return components(value, false) !== undefined;
}

export function comparePlatformToolsVersions(left: string, right: string): number | undefined {
	const a = components(left, true), b = components(right, true);
	if (!a || !b) { return undefined; }
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) { return a[i] < b[i] ? -1 : 1; }
	}
	return 0;
}
