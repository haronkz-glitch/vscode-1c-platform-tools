import type { CheckMode, CheckModeState, ProjectSettings } from '../core/types';
import { groupLabels, groupChecked, ruleGroups, scopeLabel, sourceGroupKeys, sourceGroups, sourceSelection,
	ruleChanges, sourceChanges, type RuleCondition, type SourceCondition } from '../core/settingsSelection';
export { SOURCE_GROUPS, type RuleCondition, type SourceCondition } from '../core/settingsSelection';
import type { ActionContext, ActionResult, JsonObject } from './types';

export type SettingsSection = 'all' | 'checkMode' | 'sources' | 'rules' | 'groups';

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

async function readSourceSection(context: ActionContext): Promise<ReturnType<typeof sourceSelection>> {
	const state = await context.getSourceSettingsState();
	checkProject(context, state);
	return sourceSelection(context.projectRoot, state);
}

function groupSummary(key: string, title: string, total: number, enabledCount: number): JsonObject {
	return { key, title, total, enabledCount, checked: groupChecked(total, enabledCount) };
}

function sourceGroupSummaries(scope: ReturnType<typeof sourceSelection>): JsonObject[] {
	return [groupSummary('all', scopeLabel, scope.entries.length, scope.enabledCount!),
		...scope.groups.map(({ sourceKind, members, enabledCount }) =>
			groupSummary(sourceGroupKeys[sourceKind], sourceGroups[sourceKind], members.length, enabledCount))];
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
				result.sources = scope.entries.map(({ source, relativePath }) => {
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
					ruleGroups(mode, settings, descriptors).map(({ key, members, enabledCount }) =>
						groupSummary(key, groupLabels[key], members.length, enabledCount))]));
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

export async function setSources(context: ActionContext, conditions: readonly SourceCondition[]): Promise<ActionResult> {
	const scope = await readSourceSection(context);
	const { selectedCount, changed } = sourceChanges(scope, conditions);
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
	const { selectedCount, changed } = ruleChanges(requireRuleSettings(context, state), conditions, state.ruleErrors);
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
