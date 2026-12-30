import { isDeepStrictEqual } from 'node:util';
import type { CheckModeProjects } from './checkModeProjects';
import type { CodeStyleEvents } from './events';
import { gitCoverage } from './gitCoverage';
import { stableHash } from './identity';
import type { IssueStore } from './issueStore';
import type { IssueReadScope, IssueReadState, ReadyIssueState } from './resultsReadiness';
import type { ReadView } from './store/readView';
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
	readonly store: Pick<IssueStore, 'sourceScope' | 'checkScope' | 'projectGeneration' | 'resultRevision' | 'coverageErrors' | 'executeRead'>;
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
	const scope: IssueReadScope = { revision, checkMode, project, settings: applied, empty,
		enabledSources: new Set(sources.map(root => root.key)), sourceKeys: known.paths.roots.map(root => root.key),
		rules: facts?.descriptors ?? local!.listRules(),
		allowsTarget: checkMode === 'changes' ? target => !!check.changed?.allows(target) : undefined };
	const read: ReadyIssueState['project'] = (operation, projection) =>
		store.executeRead({ filter: { projectKey: key }, projection: operation }, view => projection(view, scope));
	return { status: 'ready', revision, checkMode, project: read, snapshot: () => read('mcp.snapshot', (view, current) => {
		const targets = new Map<string, TargetDescriptor>();
		const issues = Array.from(visibleIssueRows(view, current, targets), row => row.full());
		const unchecked = Array.from(visibleUncheckedPairs(view, current), row => row.full());
		return { revision, project: structuredClone(project), checkMode, settings: applied, issues, targets, unchecked,
			sourceKeys: scope.sourceKeys, rules: scope.rules };
	}) };
}

type PairKey = Pick<Issue, 'projectKey' | 'ruleId' | 'targetKey'>;
export function rowPairKey(row: { field<K extends keyof PairKey>(key: K): PairKey[K] }): PairKey {
	return { projectKey: row.field('projectKey'), ruleId: row.field('ruleId'), targetKey: row.field('targetKey') };
}

/** Only explicitly requested full snapshots retain target DTOs. A page order just tracks membership. */
export function* visibleIssueRows(view: ReadView, scope: IssueReadScope, targets?: Map<string, TargetDescriptor>) {
	if (scope.empty) { return; }
	const admitted = new Set<string>();
	for (const row of view.issueRows({ projectKey: scope.project.key, status: 'current' })) {
		if (!scope.settings.rules[row.field('ruleId')]?.enabled || !scope.enabledSources.has(row.field('sourceKey'))) { continue; }
		const key = row.field('targetKey');
		if (!admitted.has(key)) {
			const target = view.getTarget(rowPairKey(row));
			if (!target || scope.allowsTarget && !scope.allowsTarget(target)) { continue; }
			admitted.add(key);
			targets?.set(key, target);
		}
		yield row;
	}
}

export function* visibleUncheckedPairs(view: ReadView, scope: IssueReadScope) {
	if (scope.empty) { return; }
	for (const row of view.pairRows({ projectKey: scope.project.key, status: 'current' }, true)) {
		if (!row.uncheckedCount() || !scope.settings.rules[row.field('ruleId')]?.enabled ||
			!scope.enabledSources.has(row.field('sourceKey'))) { continue; }
		if (scope.allowsTarget) {
			const target = row.target();
			if (!target || !scope.allowsTarget(target)) { continue; }
		}
		yield row;
	}
}
