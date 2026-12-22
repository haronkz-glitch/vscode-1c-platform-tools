import { isDeepStrictEqual } from 'node:util';
import type { CheckModeProjects } from './checkModeProjects';
import type { CodeStyleEvents } from './events';
import { gitCoverage } from './gitCoverage';
import { stableHash } from './identity';
import type { IssueStore } from './issueStore';
import type { IssueReadState } from './resultsReadiness';
import type { RuleRegistry } from './ruleCatalog/ruleRegistry';
import type { ScanScheduler } from './scheduler';
import type { SettingsProvider } from './settings';
import type { CodeStyleError, SourceRef, TargetDescriptor } from '../contracts/targets';
import type { Issue } from '../contracts/diagnostics';
import type { RuleDescriptor } from './types';

interface IssueReadContext {
	readonly instance: string;
	readonly events: CodeStyleEvents;
	readonly modes: CheckModeProjects;
	readonly rules: RuleRegistry;
	readonly scheduler: ScanScheduler;
	readonly settings: SettingsProvider;
	readonly store: Pick<IssueStore, 'sourceScope' | 'checkScope' | 'projectGeneration' | 'resultRevision' | 'coverageErrors' | 'getIssues' |
			'getTarget' | 'getPairStates'>;
	listRules(): readonly RuleDescriptor[];
	isUpdatingRule(id: string): boolean;
}

export function collectReadFacts(key: string, context: Omit<IssueReadContext, 'store'>) {
	const { events, modes, scheduler, settings, rules, instance } = context;
	const known = events.knownProject(key);
	const current = known && settings.safeRead(known.project.root);
	const selected = current?.settings ? rules.select(current.settings).map(({ id, sourceKinds }) => ({ id, sourceKinds })) : [];
	return { instance, current, mode: modes.readiness(key), selected, descriptors: context.listRules(),
		definitions: new Map(rules.list().map(({ id }) => [id, rules.revisionOf(id)])),
		known: known && { project: known.project, signature: known.signature, unconfirmed: known.unconfirmed,
			directoryErrors: known.directoryErrors, settings: known.settings, paths: { roots: known.paths.roots as readonly SourceRef[] } },
		refreshing: events.isRefreshing(key), reading: events.isReadingFile(key), readingLayout: events.isReadingFile(key, true),
		applying: settings.isApplying(key), projectError: events.projectError(key), working: scheduler.hasWork(key),
		updating: selected.some(rule => context.isUpdatingRule(rule.id)) };
}

export type ReadFacts = ReturnType<typeof collectReadFacts>;

export function inspectIssueResults(key: string, context: IssueReadContext, withCursor: boolean): IssueReadState {
	return inspect(key, context.store, withCursor, context);
}

export function inspect(key: string, store: IssueReadContext['store'], withCursor: boolean, context: IssueReadContext | ReadFacts): IssueReadState {
	const { instance } = context;
	const local = 'events' in context ? context : undefined;
	const facts = 'definitions' in context ? context : undefined;
	const known = facts?.known ?? local?.events.knownProject(key);
	const project = known?.project;
	const current = facts?.current ?? (project && local?.settings.safeRead(project.root));
	const source = store.sourceScope.snapshot(key);
	const check = store.checkScope(key);
	const mode = facts?.mode ?? local!.modes.readiness(key);
	const checkMode = current ? current.checkMode : mode.mode;
	function calculateRevision(): string {
		const appliedSettings = known?.settings;
		const catalogue = (facts?.descriptors ?? local!.rules.list()).map(rule => {
			const applied = appliedSettings?.rules[rule.id];
			return [rule.id, applied?.enabled ? [(facts ? facts.definitions.get(rule.id) : local!.rules.revisionOf(rule.id)), applied.revision] : undefined];
		});
		return stableHash(instance, key, JSON.stringify([
			store.projectGeneration(key), store.resultRevision(key), check.revision, catalogue,
			known?.signature, known?.unconfirmed.map(root => root.key),
			known && [...known.directoryErrors.values()],
			appliedSettings && [appliedSettings.enabled, appliedSettings.scanOnSave, appliedSettings.maxConcurrency, appliedSettings.categories],
			known?.paths.roots.map(root => [root.key, source.generation(root.key), source.enabled(root.key)]),
		]));
	}
	const cursorRevision = withCursor ? calculateRevision() : undefined;
	const pending = (message: string): IssueReadState =>
		({ status: 'pending', checkMode, revision: cursorRevision, code: 'resultsPending', message });
	const failed = (code: string, message: string, errors?: readonly CodeStyleError[]): IssueReadState =>
		({ status: 'error', checkMode, revision: cursorRevision, code, message, errors });
	const unavailable = () => failed('resultsUnavailable',
		'Актуальные результаты Code Style недоступны. Сохраните изменения или выполните штатную проверку проекта.');
	const errors = (details: readonly CodeStyleError[]): IssueReadState => failed(details[0].code, details[0].message, details);

	if (facts ? facts.refreshing || facts.readingLayout : local!.events.isRefreshing(key) || local!.events.isReadingFile(key, true)) {
		return pending('Code Style уточняет состав проекта и источников.');
	}
	if (facts?.applying ?? local!.settings.isApplying(key)) { return pending('Code Style применяет настройки проекта.'); }
	const projectError = facts ? facts.projectError : local!.events.projectError(key);
	if (projectError) { return errors([projectError]); }
	if (!known || !project || !current) { return unavailable(); }
	if (current.checkModeError || current.sourceError || current.error || !current.settings || !checkMode) {
		return failed('invalidSettings', current.checkModeError ?? current.sourceError ?? current.error ?? 'Настройки Code Style недоступны.');
	}
	const disabled = new Set(current.disabledSources);
	const layoutErrors = [...known.directoryErrors.values()]
		.filter(error => !error.sourceKey || !disabled.has(error.sourceKey));
	if (layoutErrors.length) { return errors(layoutErrors); }
	const unconfirmed = known.unconfirmed.filter(root => !disabled.has(root.key));
	if (unconfirmed.length) {
		return errors(unconfirmed.map(root => ({ code: 'sourceInventoryUnavailable',
			message: 'Не удалось подтвердить наличие источника Code Style: ' + root.entry,
			projectKey: key, sourceKey: root.key, path: root.entry })));
	}
	const applied = current.settings;
	if (!isDeepStrictEqual(known.settings, applied) || !source.valid || mode.mode !== checkMode || check.mode !== checkMode ||
		known.paths.roots.some(root => source.enabled(root.key) === disabled.has(root.key))) { return unavailable(); }
	const selected = facts?.selected ?? local!.rules.select(applied);
	const sources = known.paths.roots.filter(root => source.enabled(root.key));
	let empty = !selected.length || !sources.length;
	if (!empty) {
		if (facts?.updating ?? selected.some(rule => local!.isUpdatingRule(rule.id))) { return pending('Code Style обновляет правила проекта.'); }
		if (facts?.reading ?? local!.events.isReadingFile(key)) { return pending('Code Style уточняет сохранённые версии файлов.'); }
		if (mode.working) { return pending('Code Style применяет текущую область проверки Git.'); }
		if (facts?.working ?? local!.scheduler.hasWork(key)) { return pending('Code Style выполняет запланированную проверку.'); }
		if (checkMode === 'changes') {
			if (mode.error) { return errors([mode.error]); }
			const git = gitCoverage(check, sourceKey => source.enabled(sourceKey));
			if (git.errors.length) { return errors(git.errors); }
			if (!git.available || !check.changed || check.git?.sources.some(item =>
				source.enabled(item.sourceKey) && item.state === 'checking')) {
				return failed('gitStatusUnavailable', 'Область текущих изменений Git недоступна.');
			}
			empty = !sources.some(root => selected.some(rule => rule.sourceKinds.some(kind => check.changed!.hasSource(root.key, kind))));
		}
		if (!empty) {
			const missing = store.coverageErrors(project, sources, selected);
			if (missing.length) { return errors(missing); }
		}
	}

	const revision = cursorRevision ?? calculateRevision();
	return { status: 'ready', revision, checkMode, snapshot: () => {
		const issues: Issue[] = [];
		const targets = new Map<string, TargetDescriptor>();
		if (!empty) {
			const activeSources = new Set(sources.map(root => root.key));
			for (const issue of store.getIssues({ projectKey: key, status: 'current' })) {
				if (!applied.rules[issue.ruleId]?.enabled || !activeSources.has(issue.sourceKey)) { continue; }
				if (!targets.has(issue.targetKey)) {
					const target = store.getTarget(issue);
					if (!target || (checkMode === 'changes' && !check.changed?.allows(target))) { continue; }
					targets.set(issue.targetKey, target);
				}
				issues.push(issue);
			}
		}
		const unchecked = empty ? [] : store.getPairStates({ projectKey: key, status: 'current' }).filter(pair => {
			if (!pair.unchecked?.length || !applied.rules[pair.ruleId]?.enabled || !source.enabled(pair.sourceKey)) { return false; }
			if (checkMode !== 'changes') { return true; }
			const target = store.getTarget(pair);
			return !!target && !!check.changed?.allows(target);
		});
		return { revision, project: structuredClone(project), checkMode, settings: applied, issues, targets, unchecked,
			sourceKeys: known.paths.roots.map(root => root.key), rules: facts?.descriptors ?? local!.listRules() };
	} };
}
