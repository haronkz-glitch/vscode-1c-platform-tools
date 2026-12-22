import { sourceSelection } from '../core/settingsSelection';
export { scopeLabel, sourceGroups } from '../core/settingsSelection';
import type { CheckMode, RepositoryGitState, SourceGitState, SourceSettingsEntry, SourceSettingsState } from '../core/types';
import type { CodeStyleError } from '../contracts/targets';

export interface SettingsMessage {
	readonly kind: 'message';
	readonly text: string;
}

export interface SourceLeaf {
	readonly kind: 'source';
	readonly id: string;
	readonly projectKey: string;
	readonly source: SourceSettingsEntry;
	readonly relativePath: string;
	readonly duplicate: boolean;
	readonly git?: { readonly state: SourceGitState['state']; readonly tooltip: string };
}

export interface SourceGroup {
	readonly kind: 'sourceGroup';
	readonly id: string;
	readonly projectKey: string;
	readonly sourceKind: SourceSettingsEntry['kind'];
	readonly children: SourceLeaf[];
	readonly enabledCount: number;
}

export interface ScopeSection {
	readonly kind: 'scope';
	readonly id: string;
	readonly projectKey: string;
	readonly children: (SourceLeaf | SourceGroup | SettingsMessage)[];
	readonly leaves: SourceLeaf[];
	/** Absent while the layout is loading or unavailable. */
	readonly enabledCount?: number;
}

export function scopeMessage(projectKey: string, text: string): ScopeSection {
	return { kind: 'scope', id: JSON.stringify(['scope', projectKey]), projectKey,
		children: [{ kind: 'message', text }], leaves: [] };
}

export function gitErrorMessages(errors: readonly CodeStyleError[]): string[] {
	return [...new Set(errors.map(error => {
		const directory = error.repositoryRoot ?? error.path;
		return directory ? `${directory} — ${error.message}` : error.message;
	}))];
}

function gitPresentation(git: SourceGitState | undefined, repositories: ReadonlyMap<string, RepositoryGitState>): SourceLeaf['git'] {
	if (!git) { return undefined; }
	const { state } = git;
	if (state === 'checking') { return { state, tooltip: 'Получение состояния Git…' }; }
	if (state === 'none') { return { state, tooltip: 'Нет Git' }; }
	const available = git.repositoryKeys.flatMap(key => {
		const repo = repositories.get(key);
		return repo?.state === 'available' ? [repo.repositoryRoot] : [];
	});
	if (state === 'available') { return { state, tooltip: ['Git доступен', ...available].join('\n') }; }
	const lines = ['Git недоступен', ...gitErrorMessages(git.errors)];
	if (available.length) { lines.push('Проверка по доступным репозиториям продолжается.', ...available); }
	return { state, tooltip: lines.join('\n') };
}

export function buildSourceSection(root: string, state: SourceSettingsState, mode: CheckMode | undefined): ScopeSection {
	const { projectKey, sources, repositories } = state;
	const scope = sourceSelection(root, state);
	const names = new Set<string>();
	const duplicates = new Set<string>();
	for (const { name } of sources) {
		if (names.has(name)) { duplicates.add(name); }
		names.add(name);
	}
	const byKey = new Map(repositories?.map(repo => [repo.repositoryKey, repo]));
	const leaves: SourceLeaf[] = scope.entries.map(({ source, relativePath }) => ({
		kind: 'source', id: JSON.stringify(['source', projectKey, source.sourceKey]), projectKey, source,
		relativePath, duplicate: duplicates.has(source.name),
		git: mode === 'changes' ? gitPresentation(source.git, byKey) : undefined,
	}));
	const bySource = new Map(leaves.map(node => [node.source, node]));
	const children: ScopeSection['children'] = leaves.filter(node => node.source.primary);
	for (const { sourceKind, members, enabledCount } of scope.groups) {
		children.push({ kind: 'sourceGroup', id: JSON.stringify(['sourceGroup', projectKey, sourceKind]), projectKey,
			sourceKind, children: members.map(({ source }) => bySource.get(source)!), enabledCount });
	}
	return { kind: 'scope', id: JSON.stringify(['scope', projectKey]), projectKey, children, leaves,
		enabledCount: scope.enabledCount };
}
