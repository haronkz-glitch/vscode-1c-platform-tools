import * as path from 'node:path';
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

export const scopeLabel = 'Область проверки';

export const sourceGroups = {
	extension: 'Расширения', processor: 'Внешние обработки', report: 'Внешние отчёты', configuration: 'Другие конфигурации',
} as const;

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

export function buildSourceSection(root: string, { projectKey, sources, repositories }: SourceSettingsState, mode: CheckMode | undefined): ScopeSection {
	const names = new Set<string>();
	const duplicates = new Set<string>();
	for (const { name } of sources) {
		if (names.has(name)) { duplicates.add(name); }
		names.add(name);
	}
	const byKey = new Map(repositories?.map(repo => [repo.repositoryKey, repo]));
	const leaves: SourceLeaf[] = sources.map(source => ({
		kind: 'source', id: JSON.stringify(['source', projectKey, source.sourceKey]), projectKey, source,
		relativePath: path.relative(root, source.root) || '.', duplicate: duplicates.has(source.name),
		git: mode === 'changes' ? gitPresentation(source.git, byKey) : undefined,
	}));
	leaves.sort((a, b) => a.source.name.localeCompare(b.source.name, 'ru') || a.relativePath.localeCompare(b.relativePath, 'ru'));
	const children: ScopeSection['children'] = leaves.filter(node => node.source.primary);
	for (const sourceKind of Object.keys(sourceGroups) as SourceSettingsEntry['kind'][]) {
		const group = leaves.filter(node => !node.source.primary && node.source.kind === sourceKind);
		if (group.length) {
			children.push({ kind: 'sourceGroup', id: JSON.stringify(['sourceGroup', projectKey, sourceKind]), projectKey,
				sourceKind, children: group, enabledCount: group.filter(node => node.source.enabled).length });
		}
	}
	return { kind: 'scope', id: JSON.stringify(['scope', projectKey]), projectKey, children, leaves,
		enabledCount: leaves.filter(node => node.source.enabled).length };
}
