import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isPromise } from 'node:util/types';
import { validateRule } from '../core/validateRule';
import type { RuleDefinition } from '../core/types';

export function fingerprint(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}
export function exportedRule(value: unknown): { rule: RuleDefinition; execution: 'worker' | 'host' } {
	if (!value || typeof value !== 'object' || Array.isArray(value) || isPromise(value) ||
		!('apiVersion' in value) || value.apiVersion !== 1) {
		throw new Error('Скрипт должен экспортировать объект с apiVersion: 1 и одним правилом.');
	}
	if (!('rule' in value) || !value.rule || typeof value.rule !== 'object' || Array.isArray(value.rule)) {
		throw new Error('В экспорте скрипта ожидается объект rule.');
	}
	const execution = 'execution' in value ? value.execution : 'worker';
	if (execution !== 'worker' && execution !== 'host') { throw new Error('Недопустимый режим исполнения правила.'); }
	const rule = value.rule as RuleDefinition;
	validateRule(rule);
	return { rule, execution };
}
