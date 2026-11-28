import type { EffectiveRuleSettings, ProjectSettings, RuleDescriptor } from '../core/types';
import { GROUPS, type GroupKey, type Grouping } from './issuesTreeModel';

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

export type SettingsTreeNode = SettingsGroupNode | SettingsRuleNode;

export function buildSettingsTree(mode: Grouping, settings: ProjectSettings, descriptors: readonly RuleDescriptor[]): SettingsGroupNode[] {
	const { projectKey } = settings;
	const buckets = new Map<GroupKey, SettingsRuleNode[]>(GROUPS[mode].map(key => [key, []]));
	for (const rule of descriptors) {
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
