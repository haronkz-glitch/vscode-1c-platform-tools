import type { CheckModeState, ProjectSettings, RuleDescriptor } from '../core/types';
import type { EffectiveRuleSettings } from '../contracts/rule';
import { GROUPS, type GroupKey, type Grouping } from './issuesTreeModel';
import { gitErrorMessages, type ScopeSection, type SettingsMessage, type SourceGroup, type SourceLeaf } from './sourceSettingsTree';

export interface SettingsRuleNode {
	readonly kind: 'rule';
	readonly id: string;
	readonly projectKey: string;
	readonly rule: RuleDescriptor;
	readonly settings: EffectiveRuleSettings;
	readonly blocked?: 'linter' | 'category';
}

export interface SettingsGroupNode {
	readonly kind: 'group';
	readonly id: string;
	readonly projectKey: string;
	readonly key: GroupKey;
	readonly enabledCount: number;
	readonly children: SettingsRuleNode[];
}

export interface RulesSection {
	readonly kind: 'rules';
	readonly id: string;
	readonly projectKey: string;
	readonly children: (SettingsGroupNode | SettingsMessage)[];
}

export interface CheckModeNode extends CheckModeState {
	readonly kind: 'checkMode';
	readonly id: string;
}
export type SettingsTreeNode = CheckModeNode | SettingsGroupNode | SettingsRuleNode | RulesSection | ScopeSection | SourceGroup | SourceLeaf;

export function groupChecked(total: number, enabledCount: number): boolean {
	return total > 0 && enabledCount === total;
}

export function checkModeGitDetails(mode: CheckModeState): { description?: string; tooltip?: string } {
	if (mode.mode !== 'changes' || mode.modeError) { return {}; }
	const status = {
		checking: 'Проверка Git…',
		available: undefined,
		unavailable: 'Нет Git',
		partial: 'Часть репозиториев Git недоступна',
		error: 'Git недоступен',
	}[mode.gitState];
	const projectErrors = mode.errors.filter(error => error.sourceKey === undefined);
	const reasons = gitErrorMessages([...projectErrors, ...mode.errors]);
	if (!reasons.length && mode.reason) { reasons.push(mode.reason); }
	return {
		description: [status, reasons[0]].filter(Boolean).join(' · ') || undefined,
		tooltip: [status, ...reasons].filter(Boolean).join('\n') || undefined,
	};
}

export function buildSettingsTree(mode: Grouping, settings: ProjectSettings, descriptors: readonly RuleDescriptor[]): SettingsGroupNode[] {
	const { projectKey } = settings;
	const buckets = new Map<GroupKey, SettingsRuleNode[]>(GROUPS[mode].map(key => [key, []]));
	for (const rule of descriptors) {
		if (!Object.hasOwn(settings.rules, rule.id)) { continue; }
		const effective = settings.rules[rule.id];
		const blocked = effective.configuredEnabled && !effective.enabled
			? settings.enabled ? 'category' : 'linter'
			: undefined;
		buckets.get(effective[mode])!.push({
			kind: 'rule', id: JSON.stringify(['rule', projectKey, rule.id]), projectKey, rule, settings: effective, blocked,
		});
	}
	return Array.from(buckets, ([key, children]) => {
		children.sort((a, b) => a.rule.title.localeCompare(b.rule.title, 'ru') || a.rule.id.localeCompare(b.rule.id));
		return {
			kind: 'group', id: JSON.stringify(['group', projectKey, mode, key]), projectKey, key, children,
			enabledCount: children.filter(node => node.settings.configuredEnabled).length,
		};
	});
}
