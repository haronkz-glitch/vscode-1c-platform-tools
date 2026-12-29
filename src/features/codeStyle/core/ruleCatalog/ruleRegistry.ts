import type { RuleDefinition } from '../../contracts/rule';
import type { RuleArea, RuleCategory } from '../../contracts/diagnostics';
import type { RuleOrigin, ProjectSettings } from '../types';
import type { SourceKind, TargetDescriptor } from '../../contracts/targets';
import { compareText } from '../stableIdentity';
import { validateRule } from './validateRule';
import type { ModuleBinding, RuleBinding } from '../requests/targetData';

export class RuleRegistry {
	private readonly entries = new Map<string, { definition: RuleDefinition; binding: RuleBinding; origin: RuleOrigin }>();
	private revision = 0;
	get size(): number { return this.entries.size; }
	get registryRevision(): number { return this.revision; }

	private add(definitions: readonly RuleDefinition[], origin: RuleOrigin, bindings?: ReadonlyMap<string, ModuleBinding>, defaultKind: 'builtin' | 'unbound' = 'unbound'): void {
		const ids = new Set<string>();
		for (const definition of definitions) {
			validateRule(definition);
			if (this.entries.has(definition.id) || ids.has(definition.id)) {
				throw new Error(`Правило Code Style уже зарегистрировано: ${definition.id}`);
			}
			ids.add(definition.id);
		}
		for (const definition of definitions) {
			const binding = bindings?.get(definition.id) ?? { kind: defaultKind };
			this.entries.set(definition.id, { definition, origin, binding: { ...binding, id: definition.id, definitionRevision: ++this.revision } });
		}
	}
	register(definition: RuleDefinition, kind: 'builtin' | 'unbound' = 'unbound'): void { this.add([definition], 'builtin', undefined, kind); }
	registerBuiltins(definitions: readonly RuleDefinition[]): void {
		this.add(definitions, 'builtin', undefined, 'builtin');
	}
	addUserRules(definitions: readonly RuleDefinition[], bindings?: ReadonlyMap<string, ModuleBinding>): void {
		this.add(definitions, 'user', bindings);
	}
	private isUser(id: string): boolean {
		const entry = this.entries.get(id);
		if (entry?.origin === 'builtin') {
			throw new Error('Нельзя изменить встроенное правило Code Style: ' + id);
		}
		return !!entry;
	}
	updateUserRule(definition: RuleDefinition, binding?: ModuleBinding): void {
		validateRule(definition);
		if (!this.isUser(definition.id)) { throw new Error('Неизвестное правило Code Style: ' + definition.id); }
		this.entries.set(definition.id, { definition, origin: 'user', binding: { ...(binding ?? { kind: 'unbound' }), id: definition.id, definitionRevision: ++this.revision } });
	}
	removeUserRule(id: string): boolean {
		if (!this.isUser(id)) { return false; }
		this.entries.delete(id);
		this.revision++;
		return true;
	}

	bindingOf(id: string): RuleBinding | undefined { return this.entries.get(id)?.binding; }
	revisionOf(id: string): number | undefined { return this.bindingOf(id)?.definitionRevision; }
	originOf(id: string): RuleOrigin | undefined { return this.entries.get(id)?.origin; }
	get(id: string): RuleDefinition | undefined { return this.entries.get(id)?.definition; }
	supportsTarget(id: string, target: TargetDescriptor): boolean {
		const rule = this.get(id);
		if (!rule?.sourceKinds.includes(target.sourceKind)) { return false; }
		// Views must retain neighboring findings while the engine reports a broken predicate.
		try { return rule.supportsTarget?.(target) !== false; }
		catch { return true; }
	}
	list(): readonly RuleDefinition[] {
		return Array.from(this.entries.values(), entry => entry.definition).sort((a, b) => compareText(a.id, b.id));
	}
	select(settings: ProjectSettings, filters: {
		ruleIds?: readonly string[];
		areas?: readonly RuleArea[];
		categories?: readonly RuleCategory[];
		kinds?: readonly SourceKind[];
	} = {}): readonly RuleDefinition[] {
		if (!settings.enabled) { return []; }
		return this.list().filter((rule) =>
			settings.rules[rule.id]?.enabled &&
			(!filters.ruleIds || filters.ruleIds.includes(rule.id)) &&
			(!filters.areas || filters.areas.includes(settings.rules[rule.id].area)) &&
			(!filters.categories || filters.categories.includes(settings.rules[rule.id].category)) &&
			(!filters.kinds || rule.sourceKinds.some((kind) => filters.kinds?.includes(kind)))
		);
	}
}
