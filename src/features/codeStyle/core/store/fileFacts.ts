import { canonicalFileUri } from '../identity';

export type FileEffect = 'file' | 'remove' | 'dependencies' | 'owner';
export type FileVersionFact = { uri: string; fileGeneration: number; targetGeneration: number; effect: FileEffect };
export interface FileClockState {
	generation: Map<string, number>;
	preservedTargetGeneration: Map<string, number>;
}

/** Data replicas consume an absolute observation. A delayed or repeated batch cannot revoke newer work. */
export function advanceFileGeneration(mirror: Map<string, number>, { uri, fileGeneration }: FileVersionFact): boolean {
	if (!Number.isSafeInteger(fileGeneration) || fileGeneration <= (mirror.get(uri) ?? 0)) { return false; }
	mirror.set(uri, fileGeneration);
	return true;
}

/** One address can be both a physical input and a logical owner; assign only once. */
export function issueFileFacts(state: FileClockState, effects: ReadonlyMap<string, FileEffect>): FileVersionFact[] {
	const facts = [...effects].map(([uri, effect]) => {
		const previous = state.generation.get(uri) ?? 0;
		const fileGeneration = previous + 1;
		return { uri, effect, fileGeneration,
			targetGeneration: effect === 'dependencies' ? state.preservedTargetGeneration.get(uri) ?? previous : fileGeneration };
	});
	applyFileFacts(state, facts);
	return facts;
}

/** Verify the whole envelope against its predecessor before changing either map. */
export function applyFileFacts(state: FileClockState, facts: readonly FileVersionFact[]): void {
	const seen = new Set<string>();
	for (const { uri, effect, fileGeneration, targetGeneration } of facts) {
		const previous = state.generation.get(uri) ?? 0;
		if (seen.has(uri) || uri !== canonicalFileUri(uri) || !['file', 'remove', 'dependencies', 'owner'].includes(effect) ||
			!Number.isSafeInteger(fileGeneration) || fileGeneration !== previous + 1 ||
			targetGeneration !== (effect === 'dependencies' ? state.preservedTargetGeneration.get(uri) ?? previous : fileGeneration)) {
			throw new Error('Нарушена последовательность версий файлов Code Style.');
		}
		seen.add(uri);
	}
	for (const { uri, fileGeneration, targetGeneration } of facts) {
		state.generation.set(uri, fileGeneration);
		if (targetGeneration !== fileGeneration) { state.preservedTargetGeneration.set(uri, targetGeneration); }
		else { state.preservedTargetGeneration.delete(uri); }
	}
}
