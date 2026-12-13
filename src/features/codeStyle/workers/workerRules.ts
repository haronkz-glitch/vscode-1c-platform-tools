import { createRequire } from 'node:module';
import { RuleRegistry } from '../core/ruleCatalog/ruleRegistry';
import { SourceDataError } from '../core/sourceError';
import type { RuleRef } from '../core/requests/targetData';
import type { RuleDefinition } from '../contracts/rule';
import { registerRules } from '../rules/registerRules';
import { exportedRule, fingerprint, forgetRuleModule } from '../userRules/ruleModule';

export class WorkerRules {
	private readonly builtins = new RuleRegistry();
	private readonly modules = new Map<string, { revision: number; path: string; fingerprint: string; moduleId: string; definition: RuleDefinition }>();

	constructor() { registerRules(this.builtins); }

	load(ref: RuleRef): RuleDefinition {
		if (ref.kind === 'builtin') {
			const rule = this.builtins.get(ref.id);
			if (!rule) { throw new Error('Неизвестное встроенное правило: ' + ref.id); }
			return rule;
		}
		const cached = this.modules.get(ref.id);
		if (cached?.revision === ref.definitionRevision && cached.path === ref.path && cached.fingerprint === ref.fingerprint) { return cached.definition; }
		const nativeRequire = createRequire(__filename);
		const moduleId = nativeRequire.resolve(ref.path);
		if (fingerprint(moduleId) !== ref.fingerprint) {
			throw new SourceDataError('userRuleVersionMismatch', `Установленный скрипт ${ref.id} отличается от зарегистрированной версии.`);
		}
		const previous = nativeRequire.cache[moduleId];
		forgetRuleModule(moduleId);
		try {
			const { rule, execution } = exportedRule(nativeRequire(moduleId), moduleId);
			if (rule.id !== ref.id) { throw new Error(`Поле id не соответствует регистрации. Ожидалось ${ref.id}, получено ${rule.id}.`); }
			if (execution !== 'worker') { throw new Error(`Для правила ${ref.id} ожидалось execution = worker, получено ${execution}.`); }
			if (cached && cached.moduleId !== moduleId) { this.invalidate(ref.id, cached.revision); }
			this.modules.set(ref.id, { revision: ref.definitionRevision, path: ref.path, fingerprint: ref.fingerprint, moduleId, definition: rule });
			return rule;
		} catch (error) {
			if (previous) { nativeRequire.cache[moduleId] = previous; }
			else { forgetRuleModule(moduleId); }
			throw error;
		}
	}

	invalidate(id: string, revision: number): void {
		const cached = this.modules.get(id);
		if (cached?.revision !== revision) { return; }
		this.modules.delete(id);
		forgetRuleModule(cached.moduleId);
	}
}
