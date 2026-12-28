import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validateRule } from '../core/ruleCatalog/validateRule';
import type { RuleDefinition } from '../contracts/rule';

export { inactiveRuleIdentity } from '../core/ruleCatalog/validateRule';

export function forgetRuleModule(moduleId: string): void {
	delete require.cache[moduleId];
}

export function fingerprint(path: string): string {
	const bytes = readFileSync(path);
	if (!isUtf8(bytes)) { throw new Error(`Скрипт должен быть в кодировке UTF-8: ${path}`); }
	return createHash('sha256').update(bytes).digest('hex');
}
export function exportedRule(value: unknown, path?: string): { rule: RuleDefinition; execution: 'worker' } {
	validateRule(value, path);
	return { rule: value, execution: 'worker' };
}
