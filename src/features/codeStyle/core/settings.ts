import * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import { logger } from '../../../shared/logger';
import { knownSettingsProject, sourceRoots } from '../sources/project/projectSource';
import { resolveSettingsProject } from '../sources/project/sourceSettings';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type RuleCategory } from '../contracts/diagnostics';
import type { ProjectSettings, ProjectSettingsState, CheckMode, RuleSettingsChange, RuleSettingsDefinition, RuleSettingsPatch, SourceSettingsChange } from './types';
import type { EffectiveRuleSettings, RuleDefinition } from '../contracts/rule';
import type { ProjectRef } from '../contracts/targets';
import { projectKeyOf, stableHash } from './identity';
import { RuleRegistry } from './ruleCatalog/ruleRegistry';
import { validOptionValue } from './ruleCatalog/validateRule';
import { reconcileRuleOptions } from './ruleOptionUpdate';
import { entry, inheritedRulesKey, isRecord, members, projectRulesKey, RuleSettingsLayer, type RulePatchChange } from './ruleSettingsLayers';

const log = logger.scope('code-style');
const disabledSourcesKey = 'codeStyle.projectDisabledSources';
const modesKey = 'codeStyle.projectCheckModes';

function configuredRule(table: unknown, ruleId: string): unknown {
	if (!isRecord(table)) { throw new Error(`${inheritedRulesKey}: ожидается объект`); }
	return entry(table, ruleId);
}

function defaultOptions(rule: RuleSettingsDefinition): NonNullable<RuleSettingsPatch['options']> {
	return Object.fromEntries(Object.entries(rule.options ?? {}).map(([key, schema]) => [key, schema.default]));
}

function modeMap(cfg: vscode.WorkspaceConfiguration): Record<string, unknown> {
	const map: unknown = cfg.get(modesKey, {});
	if (!isRecord(map)) { throw new Error(modesKey + ': ожидается объект.'); }
	return map;
}

function modeFor(cfg: vscode.WorkspaceConfiguration, key: string): CheckMode {
	const value = entry(modeMap(cfg), key);
	if (value === undefined) { return 'all'; }
	if (value !== 'all' && value !== 'changes') {
		throw new Error(modesKey + '[' + key + ']: ожидается all или changes.');
	}
	return value;
}

function sourceConfiguration(cfg: vscode.WorkspaceConfiguration, projectKey: string) {
	const projects: unknown = cfg.get(disabledSourcesKey, {});
	if (!isRecord(projects)) { throw new Error(disabledSourcesKey + ': ожидается объект'); }
	const value = entry(projects, projectKey);
	if (value !== undefined && (!Array.isArray(value) ||
		!value.every(key => typeof key === 'string' && key.trim().length > 0) || new Set(value).size !== value.length)) {
		throw new Error(disabledSourcesKey + '[' + projectKey + ']: ожидается список уникальных непустых строк.');
	}
	const disabled: readonly string[] = Object.freeze([...(value ?? [])]);
	return { projects, disabled };
}

function readOptions(rule: RuleSettingsDefinition, raw: unknown): NonNullable<RuleSettingsPatch['options']> {
	if (!isRecord(raw)) { throw new Error(`${rule.id}.options: ожидается объект`); }
	return Object.fromEntries(Object.keys(raw).map(key => {
		if (!rule.options || !Object.hasOwn(rule.options, key)) { throw new Error(`Неизвестная опция: ${rule.id}.${key}`); }
		const value = entry(raw, key);
		if (!validOptionValue(rule.options[key], value)) { throw new Error(`Некорректный параметр правила: ${rule.id}.${key}`); }
		return [key, value];
	}));
}

export type SettingsWriter = Pick<SettingsProvider, 'updateCheckMode' | 'updateSourceSettings' | 'updateRuleSettings'>;

export class SettingsProvider {
	private writes = Promise.resolve();
	private readonly applying = new Set<string>();
	private previousRuleSettings?: { id: string; inherited: (projectKey: string) => unknown; projects: ReadonlyMap<string, unknown> };
	constructor(private readonly registry: RuleRegistry,
		private readonly applyRuleSettings?: (root: string, state: ProjectSettingsState) => void,
		private readonly beginApply?: (key: string) => (() => void) | undefined) {}

	isApplying(projectKey: string): boolean { return this.applying.has(projectKey); }

	private async applyWrite(projectKey: string, write: () => Promise<void>): Promise<void> {
		const release = this.beginApply?.(projectKey);
		this.applying.add(projectKey);
		try { await write(); }
		finally { this.applying.delete(projectKey); release?.(); }
	}

	read(projectRoot: string): ProjectSettings {
		return this.snapshot(this.configuration(projectRoot));
	}

	private configuration(projectRoot: string, cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(projectRoot))) {
		const boolean = (name: string, defaultValue: boolean): boolean => {
			const v: unknown = cfg.get(`codeStyle.${name}`, defaultValue);
			if (typeof v !== 'boolean') { throw new Error(`codeStyle.${name}: ожидается boolean`); }
			return v;
		};
		const enabled = boolean('enabled', true);
		const scanOnSave = boolean('scanOnSave', true);
		const maxConcurrency: unknown = cfg.get('codeStyle.maxConcurrency', 12);
		if (typeof maxConcurrency !== 'number' || !Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 12) {
			throw new Error('codeStyle.maxConcurrency: допустимо целое число 1..12');
		}
		const categoriesRaw: unknown = cfg.get('codeStyle.categories', {});
		const rulesRaw: unknown = cfg.get(inheritedRulesKey, {});
		if (!isRecord(categoriesRaw) || !isRecord(rulesRaw)) {
			throw new Error('codeStyle.categories и codeStyle.rules должны быть объектами');
		}
		const categories = {} as Record<RuleCategory, boolean>;
		for (const category of RULE_CATEGORIES) {
			const value = categoriesRaw[category] === undefined ? true : categoriesRaw[category];
			if (typeof value !== 'boolean') { throw new Error(`codeStyle.categories.${category}: ожидается boolean`); }
			categories[category] = value;
		}
		const projectKey = projectKeyOf(projectRoot);
		const projects: unknown = cfg.get(projectRulesKey, {});
		if (!isRecord(projects)) { throw new Error('codeStyle.projectRules: ожидается объект'); }
		const project = entry(projects, projectKey);
		if (project !== undefined && !isRecord(project)) {
			throw new Error(`codeStyle.projectRules[${projectKey}]: ожидается объект`);
		}
		return { cfg, projects, project: project ?? {}, inherited: rulesRaw,
			common: { projectKey, enabled, scanOnSave, maxConcurrency, categories: Object.freeze(categories) } };
	}

	private snapshot(config: ReturnType<SettingsProvider['configuration']>, ruleErrors?: Record<string, string>,
		ruleIds?: readonly string[]): ProjectSettings {
		const rules: Record<string, EffectiveRuleSettings> = Object.create(null);
		const definitions = ruleIds === undefined ? this.registry.list() : Array.from(new Set(ruleIds), id => this.registry.get(id));
		for (const rule of definitions) {
			if (!rule) { continue; }
			try {
				rules[rule.id] = this.effectiveRule(rule, config);
			} catch (error) {
				if (!ruleErrors) { throw error; }
				ruleErrors[rule.id] = error instanceof Error ? error.message : String(error);
			}
		}
		return Object.freeze({ ...config.common, rules: Object.freeze(rules) });
	}

	private projectPatch(rule: RuleSettingsDefinition, value: unknown, optionsReader = readOptions, inactiveId?: string): RuleSettingsPatch {
		const id = rule.id;
		if (!isRecord(value)) { throw new Error(`codeStyle.projectRules (${id}): ожидается объект`); }
		const fields = members(value);
		for (const [key, field] of Object.entries(fields)) {
			if (key === 'options') { fields.options = optionsReader(rule, field); continue; }
			if (key === 'area' || key === 'category') {
				const origin = this.registry.originOf(id);
				if (origin === 'builtin' || origin === undefined && id !== inactiveId) {
					throw new Error(`Нельзя изменить ${key} встроенного правила ${id}.`);
				}
			}
			const valid = key === 'enabled' ? typeof field === 'boolean'
				: key === 'severity' ? SEVERITIES.some(item => item === field)
				: key === 'area' ? RULE_AREAS.some(item => item === field)
				: key === 'category' && RULE_CATEGORIES.some(item => item === field);
			if (!valid) { throw new Error(`codeStyle.projectRules (${id}): недопустимое поле или значение ${key}.`); }
		}
		return fields;
	}

	private effectiveRule(rule: RuleDefinition, settings: ReturnType<SettingsProvider['configuration']>): EffectiveRuleSettings {
		const previous = this.previousRuleSettings?.id === rule.id ? this.previousRuleSettings : undefined;
		const values = this.ruleValues(rule, previous ? previous.inherited(settings.common.projectKey) : entry(settings.inherited, rule.id),
			previous ? previous.projects.get(settings.common.projectKey) : entry(settings.project, rule.id));
		const { configuredEnabled, area, category, severity, options } = values;
		const ruleEnabled = settings.common.enabled && settings.common.categories[category] && configuredEnabled;
		return Object.freeze({
			...values, enabled: ruleEnabled, options: Object.freeze(options),
			revision: stableHash(String(ruleEnabled), area, category, severity,
				JSON.stringify(Object.entries(options).sort(([a], [b]) => a.localeCompare(b)))),
		});
	}

	private ruleValues(rule: RuleSettingsDefinition, inherited: unknown, project: unknown, optionsReader = readOptions, inactiveId?: string) {
		if (inherited !== undefined && !isRecord(inherited)) { throw new Error(`codeStyle.rules.${rule.id}: ожидается объект`); }
		const config = inherited ?? {};
		const inheritedEnabled = Object.hasOwn(config, 'enabled') ? config.enabled : rule.defaultEnabled;
		if (typeof inheritedEnabled !== 'boolean') {
			throw new Error(`codeStyle.rules.${rule.id}.enabled: ожидается boolean`);
		}
		const severity = Object.hasOwn(config, 'severity') ? config.severity : rule.defaultSeverity;
		if (typeof severity !== 'string' || !SEVERITIES.includes(severity as typeof SEVERITIES[number])) {
			throw new Error(`codeStyle.rules.${rule.id}.severity: неизвестный уровень`);
		}
		const inheritedOptions = Object.hasOwn(config, 'options') ? optionsReader(rule, entry(config, 'options')) : {};
		const patch = project === undefined ? {} : this.projectPatch(rule, project, optionsReader, inactiveId);
		return { configuredEnabled: patch.enabled ?? inheritedEnabled, area: patch.area ?? rule.area,
			category: patch.category ?? rule.category, severity: patch.severity ?? severity as EffectiveRuleSettings['severity'],
			options: { ...defaultOptions(rule), ...inheritedOptions, ...patch.options } };
	}

	/** Re-evaluate only one rule at commit, not all definitions for every checked pair. */
	revisionFor(projectRoot: string, ruleId: string): string | undefined {
		return this.revisionsFor(projectRoot)(ruleId);
	}

	/** Share a successful configuration read only within one synchronous batch filter. */
	revisionsFor(projectRoot: string) {
		let config: ReturnType<SettingsProvider['configuration']> | undefined;
		return (ruleId: string): string | undefined => {
			const rule = this.registry.get(ruleId);
			if (!rule) { return undefined; }
			return this.effectiveRule(rule, config ??= this.configuration(projectRoot)).revision;
		};
	}

	updateRuleSettings(root: string, changes: readonly RuleSettingsChange[]): Promise<void> {
		return this.enqueue(() => this.saveRuleSettings(root, changes));
	}

	private prepareRuleSettings(previous: RuleSettingsDefinition, next: RuleDefinition, projectRoots: readonly string[], inactiveId?: string) {
		const id = previous.id;
		const folders = vscode.workspace.workspaceFolders ?? [];
		const inheritedLayers = [
			new RuleSettingsLayer(inheritedRulesKey, 'globalValue'),
			new RuleSettingsLayer(inheritedRulesKey, 'workspaceValue'),
			// A single-folder workspace stores its Workspace setting in the folder's settings.json.
			...(vscode.workspace.workspaceFile || folders.length > 1
				? folders.map(folder => new RuleSettingsLayer(inheritedRulesKey, 'workspaceFolderValue', folder.uri)) : []),
		];
		const projectsLayer = new RuleSettingsLayer(projectRulesKey, 'globalValue');
		const readInherited = (uri: vscode.Uri | null) => configuredRule(
			vscode.workspace.getConfiguration('1c-platform-tools', uri).get(inheritedRulesKey, {}), id);
		const active = new Map(projectRoots.map(root => [projectKeyOf(root), readInherited(vscode.Uri.file(root))]));
		const folderValues = new Map(folders.map(folder => [folder.uri.toString(), readInherited(folder.uri)]));
		const unscoped = readInherited(null);
		const inheritedFor = (key: string, includeWorkspace: boolean): unknown => {
			if (active.has(key)) { return active.get(key); }
			const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(key));
			return folder ? folderValues.get(folder.uri.toString()) : includeWorkspace
				? unscoped : entry(inheritedLayers[0].initial ?? {}, id);
		};
		const optionValues = (options: unknown) => {
			if (!isRecord(options)) { throw new Error(`${id}.options: ожидается объект`); }
			return members(options);
		};
		const optionsFor = (patch: unknown) => isRecord(patch) && Object.hasOwn(patch, 'options')
			? optionValues(entry(patch, 'options')) : {};
		const reconcile = (options: Record<string, unknown>) => reconcileRuleOptions(previous, next, options);
		const patchFor = (value: unknown): Record<string, unknown> | undefined => {
			if (value === undefined) { return undefined; }
			if (!isRecord(value)) { throw new Error(`Настройки правила ${id}: ожидается объект`); }
			return Object.hasOwn(value, 'options') ? { ...members(value), options: reconcile(optionsFor(value)) } : members(value);
		};
		const writes: { layer: RuleSettingsLayer; changes: readonly RulePatchChange[] }[] = inheritedLayers.map(layer => {
			const before = entry(layer.initial ?? {}, id), after = patchFor(before);
			// Validate this ID even when a more specific layer normally hides its fields.
			this.ruleValues(next, after, undefined);
			return { layer, changes: isDeepStrictEqual(before, after) ? [] : [{ before, after }] };
		});
		const projects = projectsLayer.initial ?? {};
		const beforeProjects = new Map<string, unknown>();
		const changes: RulePatchChange[] = [];
		for (const projectKey of new Set([...active.keys(), ...Object.keys(projects)])) {
			const row = entry(projects, projectKey);
			if (row !== undefined && !isRecord(row)) {
				if (!active.has(projectKey)) { continue; }
				throw new Error(`${projectRulesKey}[${projectKey}]: ожидается объект`);
			}
			const before = entry(row ?? {}, id);
			beforeProjects.set(projectKey, before);
			const inherited = inheritedFor(projectKey, false);
			const old = this.ruleValues(previous, inherited, before, () => ({}), inactiveId);
			const cleaned = patchFor(before);
			const effective = this.ruleValues(next, patchFor(inherited), cleaned, readOptions, inactiveId);
			const options = reconcile({ ...defaultOptions(previous), ...optionsFor(inherited), ...optionsFor(before) });
			const delta = Object.fromEntries(Object.entries(options).filter(([key, value]) => effective.options[key] !== value));
			const nextPatch = {
				...cleaned,
				...(Object.keys(delta).length && { options: { ...optionsFor(cleaned), ...delta } }),
				...(old.configuredEnabled !== effective.configuredEnabled && { enabled: old.configuredEnabled }),
				...(old.severity !== effective.severity && { severity: old.severity }),
				...(old.area !== effective.area && { area: old.area }),
				...(old.category !== effective.category && { category: old.category }),
			};
			const after = Object.keys(nextPatch).length ? nextPatch : cleaned;
			if (!isDeepStrictEqual(before, after)) { changes.push({ projectKey, hadProject: !!row, before, after }); }
		}
		writes.push({ layer: projectsLayer, changes });
		return { writes, previousRuleSettings: { id, inherited: (key: string) => inheritedFor(key, true), projects: beforeProjects } };
	}

	replaceRuleSettings(previous: RuleSettingsDefinition, next: RuleDefinition, projectRoots: readonly string[],
		commit: () => void, onCommitted: () => void, ensureCurrent?: () => void, inactiveId?: string): Promise<void> {
		return this.enqueue(async () => {
			ensureCurrent?.();
			const { writes, previousRuleSettings } = this.prepareRuleSettings(previous, next, projectRoots, inactiveId);
			const { id } = previousRuleSettings;
			this.previousRuleSettings = previousRuleSettings;
			const attempted: typeof writes = [];
			try {
				for (const write of writes) {
					if (!write.changes.length) { continue; }
					attempted.push(write);
					await write.layer.write(id, write.changes);
					ensureCurrent?.();
				}
				commit();
			} catch (error) {
				const failures: string[] = [];
				for (const write of attempted.reverse()) {
					try { await write.layer.write(id, write.changes, true); }
					catch (failure) { failures.push(`${write.layer.label}: ${failure instanceof Error ? failure.message : String(failure)}`); }
				}
				if (failures.length) {
					throw new Error(`${error instanceof Error ? error.message : String(error)} Ошибка восстановления настроек: ${failures.join('; ')}`, { cause: error });
				}
				throw error;
			} finally { this.previousRuleSettings = undefined; }
			onCommitted();
		});
	}

	private enqueue<T>(operation: () => Promise<T>): Promise<T> {
		const write = this.writes.then(operation);
		this.writes = write.then(() => {}, () => {});
		return write;
	}

	/** Keep the snapshot, the resulting write and its confirmation in the same queue slot. */
	withWrite<T>(operation: (writer: SettingsWriter) => Promise<T>): Promise<T> {
		return this.enqueue(() => operation({
			updateCheckMode: (root, mode, validate, apply) => this.saveCheckMode(root, mode, validate, apply),
			updateSourceSettings: (root, changes, apply) => this.saveSourceSettings(root, changes, apply),
			updateRuleSettings: (root, changes) => this.saveRuleSettings(root, changes),
		}));
	}

	updateCheckMode(root: string, mode: CheckMode, validate: (project: ProjectRef, change: boolean) => Promise<void>,
		apply: (project: ProjectRef, state: ProjectSettingsState) => void): Promise<void> {
		return this.enqueue(() => this.saveCheckMode(root, mode, validate, apply));
	}

	private async saveCheckMode(root: string, mode: CheckMode, validate: (project: ProjectRef, change: boolean) => Promise<void>,
		apply: (project: ProjectRef, state: ProjectSettingsState) => void): Promise<void> {
		if (mode !== 'all' && mode !== 'changes') { throw new Error('Неизвестный режим проверки Code Style.'); }
		const project = await resolveSettingsProject(root);
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(root));
		const change = this.safeRead(root, cfg).checkMode !== mode;
		await validate(project, change);
		if (!change) { return; }
		const current: unknown = cfg.get(modesKey, {});
		const projects = isRecord(current) ? members(current) : {};
		if (mode === 'all') { delete projects[project.key]; }
		else { projects[project.key] = mode; }
		await this.applyWrite(project.key, async () => {
			await cfg.update(modesKey, projects, vscode.ConfigurationTarget.Global);
			const after = this.safeRead(root);
			apply(project, after);
			if (after.checkMode !== mode) { throw new Error(after.checkModeError ?? 'Не удалось подтвердить режим проверки.'); }
		});
	}

	updateSourceSettings(root: string, changes: readonly SourceSettingsChange[],
		apply: (project: ProjectRef, state: ProjectSettingsState) => void): Promise<void> {
		return this.enqueue(() => this.saveSourceSettings(root, changes, apply));
	}

	private async saveSourceSettings(root: string, changes: readonly SourceSettingsChange[],
		apply: (project: ProjectRef, state: ProjectSettingsState) => void): Promise<void> {
		const project = await resolveSettingsProject(root);
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
		const before = this.safeRead(project.root, cfg);
		apply(project, before);
		if (before.sourceError) { throw new Error(before.sourceError); }
		if (!Array.isArray(changes)) { throw new Error('Ожидается список изменений источников.'); }
		const keys = new Set(sourceRoots(project).map(source => source.key));
		const seen = new Set<string>(), disabled = new Set(before.disabledSources);
		let changed = false;
		for (const change of changes) {
			if (!change || !keys.has(change.sourceKey)) { throw new Error('Неизвестный источник Code Style: ' + change?.sourceKey); }
			if (seen.has(change.sourceKey) || typeof change.enabled !== 'boolean') {
				throw new Error('Некорректное изменение источника Code Style: ' + change.sourceKey);
			}
			seen.add(change.sourceKey);
			const wasEnabled = !disabled.has(change.sourceKey);
			if (wasEnabled === change.enabled) { continue; }
			if (change.enabled) { disabled.delete(change.sourceKey); }
			else { disabled.add(change.sourceKey); }
			changed = true;
		}
		if (!changed) { return; }
		const projects = members(sourceConfiguration(cfg, project.key).projects);
		projects[project.key] = [...disabled];
		await this.applyWrite(project.key, async () => {
			await cfg.update(disabledSourcesKey, projects, vscode.ConfigurationTarget.Global);
			const after = this.safeRead(project.root);
			apply(project, after);
			if (after.sourceError) { throw new Error(after.sourceError); }
			if (after.disabledSources?.length !== disabled.size || !after.disabledSources.every(key => disabled.has(key))) {
				throw new Error('Не удалось подтвердить сохранение области проверки Code Style.');
			}
		});
	}

	private async saveRuleSettings(root: string, changes: readonly RuleSettingsChange[]): Promise<void> {
		const known = knownSettingsProject(root);
		if (!known) { throw new Error('Проект отсутствует среди известных проектов и кандидатов.'); }
		if (!Array.isArray(changes)) { throw new Error('Ожидается список изменений правил.'); }
		const config = this.configuration(known.root);
		const updated = members(config.project);
		const ids = new Set<string>();
		let dirty = false;
		for (const change of changes) {
			const rule = change && this.registry.get(change.ruleId);
			if (!rule) { throw new Error('Неизвестное правило Code Style: ' + change?.ruleId); }
			const { ruleId, patch } = change;
			if (ids.has(ruleId)) { throw new Error('Повторяющийся ID правила Code Style: ' + ruleId); }
			ids.add(ruleId);
			const { options, ...fields } = this.projectPatch(rule, patch);
			const previous = Object.hasOwn(updated, ruleId) ? updated[ruleId] : {};
			if (!isRecord(previous)) { throw new Error(`codeStyle.projectRules (${ruleId}): ожидается объект`); }
			const merged: Record<string, unknown> = { ...members(previous), ...fields };
			let changed = Object.entries(fields).some(([key, value]) => entry(previous, key) !== value);
			if (options && Object.keys(options).length) {
				const saved = Object.hasOwn(previous, 'options') ? entry(previous, 'options') : {};
				if (!isRecord(saved)) { throw new Error(`${ruleId}.options: ожидается объект`); }
				changed ||= Object.entries(options).some(([key, value]) => entry(saved, key) !== value);
				merged.options = { ...members(saved), ...options };
			}
			// Validate the resulting settings even for a no-op in this batch.
			if (changed) { updated[ruleId] = merged; dirty = true; }
			this.effectiveRule(rule, { ...config, project: updated });
		}
		if (dirty) {
			// Nested configuration proxies serialize dotted project paths as configuration sections.
			const projects = members(config.projects);
			projects[config.common.projectKey] = updated;
			await this.applyWrite(config.common.projectKey, async () => {
				await config.cfg.update(projectRulesKey, projects, vscode.ConfigurationTarget.Global);
				this.applyRuleSettings?.(known.root, this.safeRead(known.root));
			});
		}
	}

	/** Settings errors are technical failures, never silent defaults. */
	safeRead(root: string, cfg?: vscode.WorkspaceConfiguration): ProjectSettingsState {
		let mode: Pick<ProjectSettingsState, 'checkMode' | 'checkModeError'>;
		try {
			cfg ??= vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(root));
			mode = { checkMode: modeFor(cfg, projectKeyOf(root)) };
		} catch (error) { mode = { checkModeError: error instanceof Error ? error.message : String(error) }; }
		let disabledSources: readonly string[];
		try {
			cfg ??= vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(root));
			disabledSources = sourceConfiguration(cfg, projectKeyOf(root)).disabled;
		}
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log.error(message);
			return { ...mode, sourceError: message, error: message };
		}
		return { ...mode, ...this.safeReadRules(root, undefined, cfg), disabledSources };
	}

	safeReadRules(root: string, ruleIds?: readonly string[], cfg?: vscode.WorkspaceConfiguration):
		Pick<ProjectSettingsState, 'settings' | 'ruleErrors' | 'error'> {
		try {
			const ruleErrors: Record<string, string> = Object.create(null);
			const settings = this.snapshot(this.configuration(root, cfg), ruleErrors, ruleIds);
			const errors = Object.values(ruleErrors);
			if (!errors.length) { return { settings }; }
			const message = errors.join('\n');
			log.error(message);
			return { settings, ruleErrors: Object.freeze(ruleErrors), error: message };
		}
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log.error(message);
			return { error: message };
		}
	}
}
