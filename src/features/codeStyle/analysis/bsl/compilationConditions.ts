import { createBranchTracker } from './branchTracker';
import { tokenStructure } from './tokenStructure';
import type { BslModel } from './types';

// Each pair of bits describes client/server for the same assignment of compilation flags.
// For further flags we distinguish a possible branch from a guaranteed one.
export function compilationConditions(model: BslModel, check: () => void) {
	const ts = model.codeTokens;
	const { directives } = tokenStructure(model, check);
	const atoms = new Map<string, number>(), bits = [0xcccccccc, 0xf0f0f0f0, 0xff00ff00, 0xffff0000];
	const client = 0x55555555, server = ~client;
	function flag(name: string): readonly [number, number] | undefined {
		if (/^(?:client|клиент|atclient|наклиенте)$/u.test(name)) { return [client, server]; }
		if (/^(?:server|сервер|atserver|насервере)$/u.test(name)) { return [server, client]; }
		if (!atoms.has(name)) { atoms.set(name, atoms.size); }
		const mask = bits[atoms.get(name)!];
		if (mask === undefined) { return; }
		const yes = /^(?:thinclient|тонкийклиент|webclient|вебклиент|мобильныйклиент|mobileclient)$/u.test(name)
			? mask & client : mask;
		return [yes, ~yes];
	}
	function masks(unknown: readonly [number, number]) {
		const track = createBranchTracker(-1, name => flag(name) ?? unknown);
		const result: number[] = [];
		for (const [i, at] of directives.entries()) {
			check();
			const mask = track(ts[at]);
			if (mask === -1) { continue; }
			if (!result.length) { result.length = ts.length; }
			result.fill(mask, at, directives[i + 1] ?? ts.length);
		}
		return result;
	}
	// An unrepresented flag may take either value but guarantees neither. Unrelated
	// conditions stay exact, including those following the end of the affected branch.
	const possible = masks([-1, -1]), guaranteed = atoms.size > bits.length ? masks([0, 0]) : possible;
	const all = atoms.size >= bits.length ? -1 : (1 << (2 << atoms.size)) - 1;
	return {
		at: (i: number) => (possible[i] ?? -1) & all,
		guaranteed: (i: number) => (guaranteed[i] ?? -1) & all,
		side: (s: 'client' | 'server') => (s === 'client' ? client : server) & all,
		all,
	};
}
