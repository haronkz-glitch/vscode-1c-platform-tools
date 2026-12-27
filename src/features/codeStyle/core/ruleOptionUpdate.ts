import type { RuleDefinition } from '../contracts/rule';
import type { RuleSettingsDefinition, RuleSettingsPatch } from './types';
import { validOptionValue } from './ruleCatalog/validateRule';

export function reconcileRuleOptions(previous: RuleSettingsDefinition, next: RuleDefinition, saved: Record<string, unknown>):
	NonNullable<RuleSettingsPatch['options']> {
	return Object.fromEntries(Object.entries(saved).flatMap(([key, value]) => {
		if (!next.options || !Object.hasOwn(next.options, key)) { return []; }
		const schema = next.options[key];
		const compatible = previous.options && Object.hasOwn(previous.options, key) &&
			previous.options[key].type === schema.type && validOptionValue(schema, value);
		return [[key, compatible ? value : schema.default]];
	}));
}
