import type { CheckMode, CheckModeState, ProjectSettings } from '../core/types';
import type { RuleArea, RuleCategory, Severity } from '../contracts/diagnostics';
import { groups } from '../presentation/rulePresentation';
import { buildSettingsTree, groupChecked } from '../presentation/settingsTreeModel';
import { buildSourceSection, scopeLabel, sourceGroups, type ScopeSection } from '../presentation/sourceSettingsTree';
import type { ActionContext, ActionResult, JsonObject } from './types';

export type SettingsSection = 'all' | 'checkMode' | 'sources' | 'rules' | 'groups';

const sourceGroupKeys = {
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

function success(data: JsonObject, incomplete = false): ActionResult {
	return { success: true, incomplete, data };
}

function checkProject(context: ActionContext, state: { readonly projectKey: string }): void {
	if (state.projectKey !== context.projectKey) { throw new Error('Получены настройки другого проекта.'); }
}

function checkModeDto({ mode, modeError, gitState, reason, clean, changedTargetsState }: CheckModeState): JsonObject {
	return { gitState,
		...(mode !== undefined && { mode }), ...(modeError !== undefined && { modeError }),
		...(reason !== undefined && { reason }), ...(clean !== undefined && { clean }),
		...(changedTargetsState !== undefined && { changedTargetsState }) };
}

async function readSourceSection(context: ActionContext): Promise<ScopeSection> {
	const state = await context.getSourceSettingsState();
	checkProject(context, state);
	return buildSourceSection(context.projectRoot, state, undefined);
}

function groupSummary(key: string, title: string, total: number, enabledCount: number): JsonObject {
	return { key, title, total, enabledCount, checked: groupChecked(total, enabledCount) };
}

function sourceGroupSummaries(scope: ScopeSection): JsonObject[] {
	return [groupSummary('all', scopeLabel, scope.leaves.length, scope.enabledCount!),
		...scope.children.flatMap(node => node.kind === 'sourceGroup'
			? [groupSummary(sourceGroupKeys[node.sourceKind], sourceGroups[node.sourceKind], node.children.length, node.enabledCount)]
			: [])];
}

function requireRuleSettings(context: ActionContext, { settings, error }: ReturnType<ActionContext['getSettingsState']>): ProjectSettings {
	if (!settings) { throw new Error(error ?? 'Настройки правил Code Style недоступны.'); }
	checkProject(context, settings);
	return settings;
}

export async function readSettings(context: ActionContext, section: SettingsSection): Promise<ActionResult> {
	const result: Record<string, JsonObject | JsonObject[] | string> = { projectKey: context.projectKey };
	const summaries: Record<string, JsonObject | JsonObject[]> = {};
	const warnings: JsonObject[] = [];
	const include = (name: SettingsSection) => section === 'all' || section === name;
	const read = async (name: SettingsSection, operation: () => void | Promise<void>) => {
		try { await operation(); }
		catch (error) {
			warnings.push({ section: name, reason: error instanceof Error ? error.message : String(error) });
		}
	};

	if (include('checkMode')) {
		await read('checkMode', async () => {
			const state = await context.getCheckModeState();
			checkProject(context, state);
			result.checkMode = checkModeDto(state);
			if (state.modeError || !state.mode) {
				warnings.push({ section: 'checkMode', reason: state.modeError ?? 'Режим проверки Code Style недоступен.' });
			}
		});
	}
	if (include('sources') || include('groups')) {
		await read('sources', async () => {
			const scope = await readSourceSection(context);
			if (include('sources')) {
				result.sources = scope.leaves.map(({ source, relativePath }) => {
					const { sourceKey, name, kind, primary, enabled } = source;
					return { sourceKey, name, kind, primary, enabled, relativePath };
				});
			}
			if (include('groups')) { summaries.sources = sourceGroupSummaries(scope); }
		});
	}
	if (include('rules') || include('groups')) {
		await read('rules', () => {
			const state = context.getSettingsState();
			const settings = requireRuleSettings(context, state);
			const descriptors = context.listRules();
			if (include('rules')) {
				result.rules = descriptors.flatMap(({ id: ruleId, title, origin }) => {
					if (!Object.hasOwn(settings.rules, ruleId)) { return []; }
					const { area, category, severity, configuredEnabled, enabled } = settings.rules[ruleId];
					return [{ ruleId, title, origin, area, category, severity, configuredEnabled, enabled }];
				});
			}
			if (include('groups')) {
				summaries.rules = Object.fromEntries((['area', 'category', 'severity'] as const).map(mode => [mode,
					buildSettingsTree(mode, settings, descriptors).map(({ key, children, enabledCount }) =>
						groupSummary(key, groups[key].label, children.length, enabledCount))]));
			}
			for (const { id: ruleId, title } of descriptors) {
				if (!Object.hasOwn(settings.rules, ruleId)) {
					warnings.push({ ruleId, title, reason: state.ruleErrors?.[ruleId] ?? 'Настройки правила недоступны.' });
				}
			}
		});
	}
	if (Object.keys(summaries).length) { result.groups = summaries; }
	if (warnings.length) { result.warnings = warnings; }
	return success(result, warnings.length > 0);
}

export async function setCheckMode(context: ActionContext, mode: CheckMode): Promise<ActionResult> {
	await context.updateCheckMode(mode);
	const state = await context.getCheckModeState();
	checkProject(context, state);
	if (state.mode !== mode) { throw new Error(state.modeError ?? 'Не удалось подтвердить режим проверки Code Style.'); }
	return success({ projectKey: state.projectKey, checkMode: checkModeDto(state) });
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

export async function setSources(context: ActionContext, conditions: readonly SourceCondition[]): Promise<ActionResult> {
	const scope = await readSourceSection(context);
	const sources = new Map(scope.leaves.map(({ source }) => [source.sourceKey, source.enabled]));
	const { selectedCount, changed } = finalChanges(conditions, change => {
		if ('sourceKeys' in change) {
			for (const id of change.sourceKeys) {
				if (!sources.has(id)) { throw new Error('Неизвестный источник Code Style: ' + id); }
			}
			return change.sourceKeys;
		}
		const { group } = change;
		if (group === 'all') { return [...sources.keys()]; }
		if (group === 'primary') { return scope.leaves.filter(leaf => leaf.source.primary).map(leaf => leaf.source.sourceKey); }
		const node = scope.children.find(child => child.kind === 'sourceGroup' && sourceGroupKeys[child.sourceKind] === group);
		return node?.kind === 'sourceGroup' ? node.children.map(leaf => leaf.source.sourceKey) : [];
	}, id => sources.get(id)!);
	if (changed.length) {
		await context.updateSourceSettings(changed.map(([sourceKey, enabled]) => ({ sourceKey, enabled })));
		const state = await context.getSourceSettingsState();
		checkProject(context, state);
		const confirmed = new Map(state.sources.map(source => [source.sourceKey, source.enabled]));
		for (const [sourceKey, enabled] of changed) {
			if (confirmed.get(sourceKey) !== enabled) {
				throw new Error('Не удалось подтвердить сохранение источника Code Style: ' + sourceKey);
			}
		}
	}
	return success({ projectKey: context.projectKey, selectedCount, changedCount: changed.length });
}

export async function setRules(context: ActionContext, conditions: readonly RuleCondition[]): Promise<ActionResult> {
	const explicitIds = conditions.every(change => 'ruleIds' in change) ? conditions.flatMap(change => change.ruleIds) : undefined;
	const state = context.getSettingsState(explicitIds);
	const { rules } = requireRuleSettings(context, state);
	const available = Object.entries(rules);
	const { selectedCount, changed } = finalChanges(conditions, change => {
		if ('ruleIds' in change) {
			for (const id of change.ruleIds) {
				if (Object.hasOwn(rules, id)) { continue; }
				if (state.ruleErrors && Object.hasOwn(state.ruleErrors, id)) {
					throw new Error(`Некорректные настройки правила Code Style ${id}. ${state.ruleErrors[id]}`);
				}
				throw new Error('Неизвестное правило Code Style: ' + id);
			}
			return change.ruleIds;
		}
		return available.filter(([, settings]) =>
			'all' in change ||
			('area' in change && settings.area === change.area) ||
			('category' in change && settings.category === change.category) ||
			('severity' in change && settings.severity === change.severity),
		).map(([id]) => id);
	}, id => rules[id].configuredEnabled);
	if (changed.length) {
		await context.updateRuleSettings(changed.map(([ruleId, enabled]) => ({ ruleId, patch: { enabled } })));
		const updated = context.getSettingsState(changed.map(([id]) => id));
		const confirmed = requireRuleSettings(context, updated).rules;
		for (const [ruleId, enabled] of changed) {
			if (!Object.hasOwn(confirmed, ruleId) || confirmed[ruleId].configuredEnabled !== enabled) {
				const reason = updated.ruleErrors?.[ruleId];
				throw new Error(`Не удалось подтвердить сохранение правила Code Style: ${ruleId}.${reason ? ' ' + reason : ''}`);
			}
		}
	}
	return success({ projectKey: context.projectKey, selectedCount, changedCount: changed.length });
}
