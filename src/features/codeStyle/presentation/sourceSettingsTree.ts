import * as path from 'node:path';
import type { SourceSettingsEntry, SourceSettingsState } from '../core/types';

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

export const sourceGroups = {
	extension: 'Расширения', processor: 'Внешние обработки', report: 'Внешние отчёты', configuration: 'Другие конфигурации',
} as const;

export function scopeMessage(projectKey: string, text: string): ScopeSection {
	return { kind: 'scope', id: JSON.stringify(['scope', projectKey]), projectKey,
		children: [{ kind: 'message', text }], leaves: [] };
}

export function buildSourceSection(root: string, { projectKey, sources }: SourceSettingsState): ScopeSection {
	const names = new Set<string>();
	const duplicates = new Set<string>();
	for (const { name } of sources) {
		if (names.has(name)) { duplicates.add(name); }
		names.add(name);
	}
	const leaves: SourceLeaf[] = sources.map(source => ({
		kind: 'source', id: JSON.stringify(['source', projectKey, source.sourceKey]), projectKey, source,
		relativePath: path.relative(root, source.root) || '.', duplicate: duplicates.has(source.name),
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
