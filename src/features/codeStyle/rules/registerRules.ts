import type { RuleRegistry } from '../core/ruleCatalog/ruleRegistry';
import { commonModuleTypeRule } from './metadata/common-module-type.check';
import { dbObjectAnyRefTypeRule } from './metadata/db-object-anyref-type.check';
import { dbObjectRefNonRefTypeRule } from './metadata/db-object-ref-non-ref-type.check';

export const builtinRules = [commonModuleTypeRule, dbObjectAnyRefTypeRule, dbObjectRefNonRefTypeRule];

export function registerRules(registry: RuleRegistry): void {
	registry.registerBuiltins(builtinRules);
}
