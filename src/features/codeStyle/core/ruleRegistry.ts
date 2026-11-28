import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, SOURCE_KINDS } from './types';
import type { RuleDefinition, RuleArea, RuleCategory, RuleOrigin, SourceKind, ProjectSettings, TargetDescriptor } from './types';
import { compareText } from './identity';

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
	typeof value === 'string' && list.includes(value as T);
const validText = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const validReference = (value: unknown): boolean => record(value) && validText(value.title) &&
	typeof value.url === 'string' && /^https?:\/\/[^/?#]/i.test(value.url) &&
	!/[\s\\\p{Cc}]/u.test(value.url) && URL.canParse(value.url) &&
	(value.points === undefined || (Array.isArray(value.points) && Array.from(value.points).every(validText)));
const validOption = (value: unknown): boolean => {
	if (!record(value)) { return false; }
	const option = value;
	if (!oneOf(['boolean', 'string', 'number', 'enum'], option.type)) { return false; }
	const fields = ['type', 'default', ...(option.type === 'enum' ? ['choices'] : option.type === 'number' ? ['min', 'max'] : [])];
	if (Object.keys(option).some((key) => !fields.includes(key))) { return false; }
	if (option.type === 'number') {
		return typeof option.default === 'number' && Number.isFinite(option.default) &&
			(option.min === undefined || (typeof option.min === 'number' && Number.isFinite(option.min) && option.default >= option.min)) &&
			(option.max === undefined || (typeof option.max === 'number' && Number.isFinite(option.max) && option.default <= option.max));
	}
	if (option.type === 'enum') {
		return typeof option.default === 'string' && Array.isArray(option.choices) &&
			option.choices.length > 0 && Array.from(option.choices).every(validText) &&
			new Set(option.choices).size === option.choices.length && option.choices.includes(option.default);
	}
	return typeof option.default === option.type;
};

export class RuleRegistry {
	private readonly entries = new Map<string, { definition: RuleDefinition; revision: number; origin: RuleOrigin }>();
	private revision = 0;
	get registryRevision(): number { return this.revision; }

	private validate(definition: RuleDefinition): void {
		if (!definition || typeof definition.id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(definition.id) ||
			!validText(definition.title) || !validText(definition.description) ||
			(definition.references !== undefined && (!Array.isArray(definition.references) ||
				!Array.from(definition.references).every(validReference))) ||
			!oneOf(RULE_AREAS, definition.area) || !oneOf(RULE_CATEGORIES, definition.category) ||
			!oneOf(SEVERITIES, definition.defaultSeverity) || typeof definition.defaultEnabled !== 'boolean' ||
			!Array.isArray(definition.sourceKinds) || definition.sourceKinds.length === 0 ||
			!Array.from(definition.sourceKinds).every((kind) => oneOf(SOURCE_KINDS, kind)) ||
			new Set(definition.sourceKinds).size !== definition.sourceKinds.length ||
			typeof definition.check !== 'function' ||
			(definition.showSuccessBadge !== undefined && typeof definition.showSuccessBadge !== 'boolean') ||
			(definition.supportsMetadataObjectType !== undefined && typeof definition.supportsMetadataObjectType !== 'function') ||
			(definition.supportsTarget !== undefined && typeof definition.supportsTarget !== 'function') ||
			(definition.fix !== undefined && typeof definition.fix !== 'function') ||
			(definition.options !== undefined && (!record(definition.options) ||
				Object.entries(definition.options).some(([name, value]) => !/^[a-z][a-zA-Z0-9]*$/.test(name) || !validOption(value))))) {
			throw new Error('Некорректное определение правила Code Style: ' + (definition?.id ?? 'без ID'));
		}
	}
	private add(definitions: readonly RuleDefinition[], origin: RuleOrigin): void {
		const ids = new Set<string>();
		for (const definition of definitions) {
			this.validate(definition);
			if (this.entries.has(definition.id) || ids.has(definition.id)) {
				throw new Error(`Правило Code Style уже зарегистрировано: ${definition.id}`);
			}
			ids.add(definition.id);
		}
		for (const definition of definitions) {
			this.entries.set(definition.id, { definition, origin, revision: ++this.revision });
		}
	}
	register(definition: RuleDefinition): void { this.add([definition], 'builtin'); }
	addUserRules(definitions: readonly RuleDefinition[]): void { this.add(definitions, 'user'); }
	private isUser(id: string): boolean {
		const entry = this.entries.get(id);
		if (entry?.origin === 'builtin') {
			throw new Error('Нельзя изменить встроенное правило Code Style: ' + id);
		}
		return !!entry;
	}
	updateUserRule(definition: RuleDefinition): void {
		this.validate(definition);
		if (!this.isUser(definition.id)) { throw new Error('Неизвестное правило Code Style: ' + definition.id); }
		this.entries.set(definition.id, { definition, origin: 'user', revision: ++this.revision });
	}
	removeUserRule(id: string): boolean {
		if (!this.isUser(id)) { return false; }
		this.entries.delete(id);
		this.revision++;
		return true;
	}

	revisionOf(id: string): number | undefined { return this.entries.get(id)?.revision; }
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
