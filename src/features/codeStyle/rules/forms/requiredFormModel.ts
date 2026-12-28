import type { RuleDefinition } from '../../contracts/rule';

const consumers = new WeakSet<RuleDefinition>();

export function requiresFormModel(rule: RuleDefinition): RuleDefinition {
	consumers.add(rule);
	return rule;
}

export const usesRequiredFormModel = (rule: RuleDefinition): boolean => consumers.has(rule);
