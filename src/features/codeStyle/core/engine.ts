import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { canonicalFileUri, compareText, issueLocationValid, stableIssueId } from './identity';
import { assertSaved, freezeSnapshot, persistedVersion, readPersisted, verifyDescriptorVersion, SourceDataError, sourceError } from './sourceVersion';
import type {
	CodeStyleError, ConfigurationProperties, DependencySnapshot, EffectiveRuleSettings, Issue, ProjectRef, RuleDefinition,
	RuleContext, RuleIssue, SourceProvider, TargetDescriptor, TargetSnapshot, PairStatus, PropertyCoverage,
} from './types';
import { ensureOwnedUri, fileUri } from '../sources/projectSource';

const log = logger.scope('code-style');

export interface EnginePair extends PropertyCoverage {
	readonly ruleId: string;
	readonly target: TargetDescriptor;
	readonly status: PairStatus;
	readonly issues: readonly Issue[];
	readonly sourceVersion: string;
	readonly dependencies: readonly { uri: string; version: string; generation: number }[];
	readonly error?: CodeStyleError;
}
export interface EngineTargetResult {
	readonly pairs: readonly EnginePair[];
	readonly sourceVersion: string;
}

/** Checks descriptors first and shares at most one detailed read per target. */
export class CodeStyleEngine {
	private readonly ruleProjects = new WeakMap<ProjectRef, ProjectRef>();

	async checkTarget(
		project: ProjectRef, target: TargetDescriptor, provider: SourceProvider,
		rules: readonly RuleDefinition[], settings: Readonly<Record<string, EffectiveRuleSettings>>,
		token: vscode.CancellationToken, generationOf: (uri: string) => number,
		cancellationForRule: (ruleId: string) => vscode.CancellationToken = () => token,
		configurations = new Map<string, Promise<ConfigurationProperties>>()
	): Promise<EngineTargetResult> {
		const results: EnginePair[] = [];
		const selected: RuleDefinition[] = [];
		const descriptor = freezeSnapshot({ ...target, metadata: target.metadata && { ...target.metadata } });
		let ruleProject = this.ruleProjects.get(project);
		if (!ruleProject) {
			ruleProject = freezeSnapshot(structuredClone(project));
			this.ruleProjects.set(project, ruleProject);
		}
		const failure = (rule: RuleDefinition, status: PairStatus, code: string, error: unknown, version = ''): EnginePair => {
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof Error) { log.error(rule.id + ': ' + (error.stack ?? message)); }
			return { ruleId: rule.id, target, status, issues: [], sourceVersion: version,
				dependencies: [], error: { code, message, projectKey: project.key,
					targetKey: target.targetKey, ruleId: rule.id } };
		};

		const candidates = rules.filter((rule) => rule.sourceKinds.includes(target.sourceKind) && settings[rule.id]?.enabled)
			.sort((a, b) => compareText(a.id, b.id));
		let sourceVersion = '';
		try {
			if (candidates.length && !token.isCancellationRequested) {
				await ensureOwnedUri(project, target.uri, target.sourceKey);
				const configuration = target.metadata?.configurationFile;
				if (configuration) { await ensureOwnedUri(project, fileUri(configuration), target.sourceKey); }
				// Applicability uses the verified on-disk descriptor, independent of an open draft.
				sourceVersion = await verifyDescriptorVersion(target, true);
			}
		} catch (error) {
			const resolved = sourceError(error);
			const status: PairStatus = resolved.code === 'dirtySource' || resolved.code === 'staleSource' ? 'stale'
				: resolved.code === 'unsupportedSource' ? 'unsupported' : 'error';
			for (const rule of candidates) { results.push(failure(rule, status, resolved.code, resolved)); }
			return { pairs: results, sourceVersion: '' };
		}
		for (const rule of candidates) {
			if (token.isCancellationRequested || cancellationForRule(rule.id).isCancellationRequested) {
				results.push(failure(rule, 'cancelled', 'cancelled', 'Операция отменена.'));
				continue;
			}
			try {
				if (rule.supportsTarget?.(descriptor) === false) {
					results.push({ ruleId: rule.id, target, status: 'skipped', issues: [], sourceVersion: '', dependencies: [] });
					continue;
				}
				selected.push(rule);
			} catch (error) {
				results.push(failure(rule, 'error', 'supportsTargetFailed', error));
			}
		}
		if (selected.length === 0) { return { pairs: results, sourceVersion: '' }; }

		let detailed: Promise<TargetSnapshot> | undefined;
		let detailedFailure: SourceDataError | undefined;
		const read = (): Promise<TargetSnapshot> => {
			detailed ??= provider.read(project, target, token).then((snapshot) => {
				if (snapshot.version !== sourceVersion || snapshot.uri !== target.uri || snapshot.kind !== target.sourceKind) {
					throw new SourceDataError('staleSource', 'Подробные данные не соответствуют снимку цели.');
				}
				return freezeSnapshot(snapshot);
			}).catch((error: unknown) => {
				detailedFailure = sourceError(error);
				throw detailedFailure;
			});
			return detailed;
		};
		const related = new Map<string, Promise<DependencySnapshot>>();
		const readRelated = (requestedUri: string): Promise<DependencySnapshot> => {
			const uri = canonicalFileUri(requestedUri);
			if (!related.has(uri)) {
				related.set(uri, (async () => {
					if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
					await ensureOwnedUri(project, uri);
					const snapshot = await readPersisted(uri);
					if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
					return Object.freeze({ uri, version: snapshot.version, text: snapshot.text });
				})().catch((error: unknown) => { throw sourceError(error); }));
			}
			return related.get(uri)!;
		};

		for (const rule of selected) {
			const cancellation = cancellationForRule(rule.id);
			if (token.isCancellationRequested || cancellation.isCancellationRequested) {
				results.push(failure(rule, 'cancelled', 'cancelled', 'Операция отменена.', sourceVersion));
				continue;
			}
			const used = new Map<string, number>();
			const capture = (requestedUri: string): void => {
				const uri = canonicalFileUri(requestedUri);
				if (!used.has(uri)) { used.set(uri, generationOf(uri)); }
			};
			let usedDetail = false;
			let rootRead: Promise<ConfigurationProperties> | undefined;
			try {
				// The configuration schema/support is an implicit dependency of metadata objects.
				const configuration = target.metadata && canonicalFileUri(fileUri(target.metadata.configurationFile));
				assertSaved(target.uri);
				if (configuration && configuration !== canonicalFileUri(target.uri)) {
					assertSaved(configuration);
					capture(configuration);
				}
				const context: RuleContext = {
					project: ruleProject, target: descriptor, sourceVersion, settings: freezeSnapshot(settings[rule.id]), cancellation,
					read: () => { usedDetail = true; return read(); }, readRelated: (uri) => {
						capture(uri);
						return readRelated(uri);
					},
					readConfiguration: () => {
						if (!configuration || !provider.readConfiguration) {
							throw new SourceDataError('unsupportedSource', 'Свойства конфигурационного корня недоступны.');
						}
						const key = JSON.stringify([target.sourceKey, configuration, target.metadata?.configurationVersion]);
						rootRead = configurations.get(key);
						if (!rootRead) {
							rootRead = provider.readConfiguration(project, target, token).then(freezeSnapshot)
								.catch((error: unknown) => { throw sourceError(error); });
							configurations.set(key, rootRead);
						}
						return rootRead;
					},
				};
				const raw = await rule.check(Object.freeze(context));
				if (rootRead) { await rootRead; }
				if (token.isCancellationRequested || cancellation.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
				if (detailedFailure && usedDetail) { throw detailedFailure; }
				if ('status' in raw && raw.status === 'skipped') {
					results.push({ ruleId: rule.id, target, status: 'skipped', issues: [], sourceVersion, dependencies: [] });
					continue;
				}
				const checkedPropertyKeys = 'checkedPropertyKeys' in raw ? raw.checkedPropertyKeys : undefined;
				const unverifiedPropertyKeys = 'unverifiedPropertyKeys' in raw ? raw.unverifiedPropertyKeys : undefined;
				const entries = 'issues' in raw ? raw.issues : raw;
				if (!Array.isArray(entries) || [checkedPropertyKeys, unverifiedPropertyKeys].some(keys =>
					keys !== undefined && (!Array.isArray(keys) || !keys.every(key => typeof key === 'string' && key.trim())))) {
					throw new Error('Некорректный результат проверки правила.');
				}
				const checked = new Set(checkedPropertyKeys);
				if (unverifiedPropertyKeys?.some(key => checked.has(key))) {
					throw new Error('Проверенное свойство помечено как непроверенное.');
				}
				const issues = await this.normalize(entries, rule, target, settings[rule.id].severity, project, sourceVersion);
				for (const issue of issues) {
					if (issue.propertyFindings?.some(finding => !checked.has(finding.propertyKey))) {
						throw new Error('Замечание относится к непроверенному свойству.');
					}
					for (const location of issue.relatedLocations ?? []) {
						if (location.uri !== target.uri) { capture(location.uri); }
					}
					if (issue.location.uri !== target.uri) { capture(issue.location.uri); }
				}
				const dependencies = await Promise.all([...used]
					.sort(([left], [right]) => compareText(left, right))
					.map(async ([uri, generation]) => {
						// Only read text when a rule requested it. Implicit schema/related-location
						// dependencies need a cheap version, not a full TextDocument load.
						const cached = related.get(uri);
						if (!cached) { await ensureOwnedUri(project, uri); }
						const version = cached ? (await cached).version : await persistedVersion(uri);
						if (uri === configuration && version !== target.metadata?.configurationVersion) {
							throw new SourceDataError('staleSource', 'Конфигурация изменилась во время проверки.');
						}
						return { uri, generation, version };
					}));
				if (detailedFailure && usedDetail) { throw detailedFailure; }
				if (token.isCancellationRequested || cancellation.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
				results.push({ ruleId: rule.id, target, status: 'completed', issues,
					checkedPropertyKeys: checkedPropertyKeys && [...checked],
					unverifiedPropertyKeys: unverifiedPropertyKeys && [...new Set(unverifiedPropertyKeys)], sourceVersion, dependencies });
			} catch (error) {
				const resolved = token.isCancellationRequested || cancellation.isCancellationRequested
					? new SourceDataError('cancelled', 'Операция отменена.')
					: sourceError(error, 'ruleCheckFailed');
				const status: PairStatus = resolved.code === 'cancelled' ? 'cancelled'
					: resolved.code === 'unsupportedSource' ? 'unsupported'
						: (resolved.code === 'dirtySource' || resolved.code === 'staleSource') ? 'stale' : 'error';
				results.push(failure(rule, status, resolved.code, resolved, sourceVersion));
			}
		}
		return { pairs: results, sourceVersion };
	}

	private async normalize(raw: readonly RuleIssue[], rule: RuleDefinition, target: TargetDescriptor,
		severity: Issue['severity'], project: ProjectRef, sourceVersion: string): Promise<readonly Issue[]> {
		const validated: RuleIssue[] = [];
		for (const issue of raw) {
			if (!issue || typeof issue.message !== 'string' || !issue.message.trim() ||
				!issue.location || !issueLocationValid(issue.location) ||
				!Array.isArray(issue.relatedLocations ?? []) ||
				(issue.relatedLocations ?? []).some((location) => !issueLocationValid(location)) ||
				(issue.anchor !== undefined && (typeof issue.anchor !== 'string' || issue.anchor.length === 0))) {
				throw new Error('Правило вернуло некорректную локацию или сообщение.');
			}
			const identity = issue as Partial<Issue>;
			if ((identity.projectKey !== undefined && identity.projectKey !== target.projectKey) ||
				(identity.sourceKey !== undefined && identity.sourceKey !== target.sourceKey) ||
				(identity.targetKey !== undefined && identity.targetKey !== target.targetKey)) {
				throw new Error('Замечание относится к другой проверяемой цели.');
			}
			await ensureOwnedUri(project, issue.location.uri);
			for (const location of issue.relatedLocations ?? []) { await ensureOwnedUri(project, location.uri); }
			if (issue.fix !== undefined && (!rule.fix || !issue.fix || typeof issue.fix.kind !== 'string' ||
				!issue.fix.kind.trim() || (issue.fix.description !== undefined && typeof issue.fix.description !== 'string'))) {
				throw new Error('Правило вернуло недопустимое описание исправления.');
			}
			if ((issue.propertyFindings !== undefined && (!Array.isArray(issue.propertyFindings) ||
				issue.propertyFindings.some(f => !f || typeof f.propertyKey !== 'string' || !f.propertyKey.trim() ||
					typeof f.message !== 'string' || !f.message.trim()))) ||
				(issue.profileId !== undefined && (typeof issue.profileId !== 'string' || !issue.profileId.trim())) ||
				(issue.profileLabel !== undefined && (typeof issue.profileLabel !== 'string' || !issue.profileLabel.trim())) ||
				(issue.propertyDifferences !== undefined && (!Array.isArray(issue.propertyDifferences) ||
					issue.propertyDifferences.some(d => !d || typeof d.propertyKey !== 'string' || !d.propertyKey.trim() ||
						typeof d.message !== 'string' || !d.message.trim() || ![d.actual, d.expected].every(value =>
							typeof value === 'boolean' || typeof value === 'string'))))) {
				throw new Error('Правило вернуло некорректное описание отличий свойств.');
			}
			validated.push({
				message: issue.message, anchor: issue.anchor, fix: issue.fix && { ...issue.fix },
				profileId: issue.profileId, profileLabel: issue.profileLabel,
				propertyFindings: issue.propertyFindings?.map(({ propertyKey, message }) => ({ propertyKey, message })),
				propertyDifferences: issue.propertyDifferences?.map(({ propertyKey, actual, expected, message }) =>
					({ propertyKey, actual, expected, message })),
				location: { ...issue.location, uri: canonicalFileUri(issue.location.uri) },
				relatedLocations: issue.relatedLocations?.map((related) => ({
					...related, uri: canonicalFileUri(related.uri),
				})),
			});
		}
		validated.sort((a, b) =>
			compareText(a.location.uri, b.location.uri) ||
			a.location.range.start.line - b.location.range.start.line ||
			a.location.range.start.character - b.location.range.start.character ||
			compareText(a.anchor ?? '', b.anchor ?? '') || compareText(a.message, b.message));
		const duplicates = new Map<string, number>();
		return validated.map((issue) => {
			const anchor = issue.anchor ?? JSON.stringify([issue.location.uri, issue.location.range, issue.message]);
			const occurrence = duplicates.get(anchor) ?? 0;
			duplicates.set(anchor, occurrence + 1);
			return {
				...issue, id: stableIssueId(rule.id, target, anchor, occurrence),
				ruleId: rule.id, area: rule.area, category: rule.category, severity,
				projectKey: target.projectKey, sourceKey: target.sourceKey,
				targetKey: target.targetKey, sourceKind: target.sourceKind,
				sourceVersion,
			};
		});
	}
}
