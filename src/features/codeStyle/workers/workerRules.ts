import { createRequire } from 'node:module';
import { SourceDataError } from '../core/sourceError';
import type { RuleRef } from '../core/targetData';
import type { RuleDefinition } from '../core/types';
import { builtinRules } from '../rules/registerRules';
import { exportedRule, fingerprint } from '../userRules/ruleModule';

const nativeRequire = createRequire(__filename);
export class WorkerRules {
	private readonly modules = new Map<string, { revision: number; path: string; fingerprint: string; moduleId: string; definition: RuleDefinition }>();

	load(ref: RuleRef): RuleDefinition {
		if (ref.kind === 'builtin') {
			const rule = builtinRules.find(item => item.id === ref.id);
			if (!rule) { throw new Error('Неизвестное встроенное правило: ' + ref.id); }
			return rule;
		}
		const cached = this.modules.get(ref.id);
		if (cached?.revision === ref.definitionRevision && cached.path === ref.path && cached.fingerprint === ref.fingerprint) { return cached.definition; }
		if (cached) { this.invalidate(ref.id, cached.revision); }
		const moduleId = nativeRequire.resolve(ref.path);
		if (fingerprint(moduleId) !== ref.fingerprint) {
			throw new SourceDataError('userRuleVersionMismatch', 'Установленный скрипт отличается от зарегистрированной версии.');
		}
		try {
			const { rule, execution } = exportedRule(nativeRequire(moduleId));
			if (rule.id !== ref.id || execution !== 'worker') { throw new Error('Экспорт скрипта не соответствует регистрации.'); }
			this.modules.set(ref.id, { revision: ref.definitionRevision, path: ref.path, fingerprint: ref.fingerprint, moduleId, definition: rule });
			return rule;
		} catch (error) {
			delete nativeRequire.cache[moduleId];
			throw error;
		}
	}

	invalidate(id: string, revision: number): void {
		const cached = this.modules.get(id);
		if (cached?.revision !== revision) { return; }
		this.modules.delete(id);
		delete nativeRequire.cache[cached.moduleId];
	}
}
