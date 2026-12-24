import { formCommandHandlerBindingRule } from './forms/form-command-handler-binding.check';
import { formDataPathMissingMemberRule } from './forms/form-data-path-missing-member.check';
import type { RuleRegistry } from '../core/ruleCatalog/ruleRegistry';
import { commonModuleTypeRule } from './metadata/common-module-type.check';
import { dbObjectAnyRefTypeRule } from './metadata/db-object-anyref-type.check';
import { dbObjectRefNonRefTypeRule } from './metadata/db-object-ref-non-ref-type.check';

export const builtinRules = [
	commonModuleTypeRule,
	dbObjectAnyRefTypeRule,
	dbObjectRefNonRefTypeRule,
	formCommandHandlerBindingRule,
	formDataPathMissingMemberRule,
];

export function registerRules(registry: RuleRegistry): void {
	registry.registerBuiltins(builtinRules);
}
