import type { RuleRegistry } from '../core/ruleRegistry';
import { commonModuleTypeRule } from './metadata/common-module-type.check';

export function registerRules(registry: RuleRegistry): void {
	registry.register(commonModuleTypeRule);
}
