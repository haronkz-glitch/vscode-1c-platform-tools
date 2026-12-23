import * as path from 'node:path';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type RuleArea, type RuleCategory, type Severity } from '../contracts/diagnostics';
import type { IssueGrouping, IssueGroupKey, ProjectSettings, ProjectSettingsState, RuleSettingsChange, SourceSettingsState, SourceSettingsEntry } from './types';

export const GROUPS = { category: RULE_CATEGORIES, area: RULE_AREAS, severity: SEVERITIES };
export const groupLabels: Record<IssueGroupKey, string> = {
	style: 'Стиль',
	metadata: 'Метаданные',
	performance: 'Производительность',
	security: 'Безопасность',
	reliability: 'Надёжность',
	compatibility: 'Совместимость',
	bsl: 'Код BSL',
	forms: 'Формы',
	queries: 'Запросы',
	rights: 'Роли и права',
	error: 'Ошибки',
	warning: 'Предупреждения',
	information: 'Информация',
	hint: 'Подсказки',
};

export const scopeLabel = 'Область проверки';

export const sourceGroups = {
	extension: 'Расширения', processor: 'Внешние обработки', report: 'Внешние отчёты', configuration: 'Другие конфигурации',
} as const;

export function groupChecked(total: number, enabledCount: number): boolean {
	return total > 0 && enabledCount === total;
}

export const sourceGroupKeys = {
	extension: 'extensions',
	processor: 'processors',
	report: 'reports',
	configuration: 'otherConfigurations',
} as const;
export const SOURCE_GROUPS = ['all', 'primary', ...Object.values(sourceGroupKeys)] as const;
type SourceGroup = typeof SOURCE_GROUPS[number];

export type SourceCondition = { enabled: boolean } & ({ sourceKeys: string[] } | { group: SourceGroup });
export type RuleCondition = { enabled: boolean } &
	({ ruleIds: string[] } | { area: RuleArea } | { category: RuleCategory } | { severity: Severity } | { all: true });

export function sourceSelection(root: string, { sources }: SourceSettingsState) {
	const entries = sources.map(source => ({ source, relativePath: path.relative(root, source.root) || '.' }));
	entries.sort((a, b) => a.source.name.localeCompare(b.source.name, 'ru') || a.relativePath.localeCompare(b.relativePath, 'ru'));
	const groups = (Object.keys(sourceGroups) as SourceSettingsEntry['kind'][]).flatMap(sourceKind => {
		const members = entries.filter(({ source }) => !source.primary && source.kind === sourceKind);
		return members.length ? [{ sourceKind, members, enabledCount: members.filter(({ source }) => source.enabled).length }] : [];
	});
	return { entries, groups, enabledCount: entries.filter(({ source }) => source.enabled).length };
}

export function ruleGroups<T extends { id: string }>(mode: IssueGrouping, { rules }: ProjectSettings, descriptors: readonly T[]) {
	return GROUPS[mode].map(key => {
		const members = descriptors.filter(({ id }) => Object.hasOwn(rules, id) && rules[id][mode] === key);
		return { key, members, enabledCount: members.filter(({ id }) => rules[id].configuredEnabled).length };
	});
}

function finalChanges<Change extends { enabled: boolean }>(
	changes: readonly Change[],
	select: (change: Change) => readonly string[],
	currentlyEnabled: (id: string) => boolean,
) {
	const selected = new Map<string, boolean>();
	for (const change of changes) {
		for (const id of select(change)) { selected.set(id, change.enabled); }
	}
	return { selectedCount: selected.size,
		changed: [...selected].filter(([id, enabled]) => currentlyEnabled(id) !== enabled) };
}

export function sourceChanges(scope: ReturnType<typeof sourceSelection>, conditions: readonly SourceCondition[]) {
	const sources = new Map(scope.entries.map(({ source }) => [source.sourceKey, source.enabled]));
	return finalChanges(conditions, change => {
		if ('sourceKeys' in change) {
			for (const id of change.sourceKeys) {
				if (!sources.has(id)) { throw new Error('Неизвестный источник Code Style: ' + id); }
			}
			return change.sourceKeys;
		}
		const { group } = change;
		if (group === 'all') { return [...sources.keys()]; }
		if (group === 'primary') { return scope.entries.filter(leaf => leaf.source.primary).map(leaf => leaf.source.sourceKey); }
		const node = scope.groups.find(child => sourceGroupKeys[child.sourceKind] === group);
		return node?.members.map(leaf => leaf.source.sourceKey) ?? [];
	}, id => sources.get(id)!);
}

export function ruleChanges(settings: ProjectSettings, conditions: readonly RuleCondition[], errors?: Readonly<Record<string, string>>) {
	const { rules } = settings;
	const available = Object.keys(rules).map(id => ({ id }));
	return finalChanges(conditions, change => {
		if ('ruleIds' in change) {
			for (const id of change.ruleIds) {
				if (Object.hasOwn(rules, id)) { continue; }
				if (errors && Object.hasOwn(errors, id)) {
					throw new Error(`Некорректные настройки правила Code Style ${id}. ${errors[id]}`);
				}
				throw new Error('Неизвестное правило Code Style: ' + id);
			}
			return change.ruleIds;
		}
		if ('all' in change) { return Object.keys(rules); }
		const [mode, key] = 'area' in change ? ['area', change.area] as const :
			'category' in change ? ['category', change.category] as const : ['severity', change.severity] as const;
		return ruleGroups(mode, settings, available).find(group => group.key === key)!.members.map(rule => rule.id);
	}, id => rules[id].configuredEnabled);
}

/** Called inside the existing SettingsProvider writer slot by both the panel and MCP. */
export async function applyRuleSelection(projectKey: string, conditions: readonly RuleCondition[],
	read: (ids?: readonly string[]) => ProjectSettingsState, write: (changes: readonly RuleSettingsChange[]) => Promise<void>) {
	const checked = (ids?: readonly string[]) => {
		const state = read(ids);
		if (!state.settings) { throw new Error(state.error ?? 'Настройки правил Code Style недоступны.'); }
		if (state.settings.projectKey !== projectKey) { throw new Error('Получены настройки другого проекта.'); }
		return { settings: state.settings, errors: state.ruleErrors };
	};
	const ids = conditions.every(change => 'ruleIds' in change) ? conditions.flatMap(change => change.ruleIds) : undefined;
	const current = checked(ids);
	const { selectedCount, changed } = ruleChanges(current.settings, conditions, current.errors);
	if (changed.length) {
		await write(changed.map(([ruleId, enabled]) => ({ ruleId, patch: { enabled } })));
		const after = checked(changed.map(([id]) => id));
		for (const [id, enabled] of changed) {
			if (!Object.hasOwn(after.settings.rules, id) || after.settings.rules[id].configuredEnabled !== enabled) {
				const reason = after.errors?.[id];
				throw new Error('Не удалось подтвердить сохранение правила Code Style: ' + id + '.' + (reason ? ' ' + reason : ''));
			}
		}
	}
	return { selectedCount, changedCount: changed.length };
}
