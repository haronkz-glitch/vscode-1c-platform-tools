import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isAdopted, supportIcon, type ThemedIcon } from '../../metadata/objectBelonging';
import type { MetadataLeafTreeItem } from '../../metadata/metadataTreeView';
import { canonicalFileUri, projectKeyOf } from '../core/identity';
import type { StoreChange } from '../core/types';
import { getCodeStyleService } from '../registerCodeStyleFeature';
import { commonModuleTypeRule, isCommonModule } from '../rules/metadata/common-module-type.check';

const ruleId = commonModuleTypeRule.id;
const validHint = 'Сохранённое значение соответствует профилю общего модуля.';

export interface PresentationTarget {
	readonly projectKey: string;
	readonly uri: string;
}

export function metadataPresentationTarget(projectRoot: string, uri: vscode.Uri | undefined,
	objectType: string, belonging?: string): PresentationTarget | undefined {
	if (!uri || !isCommonModule(objectType) || isAdopted(belonging)) {
		return undefined;
	}
	return { projectKey: projectKeyOf(projectRoot), uri: canonicalFileUri(uri.toString()) };
}

export interface PropertyDiagnostic {
	readonly state: 'valid' | 'invalid';
	readonly tooltip: string;
}
export type PropertyDiagnostics = Readonly<Record<string, PropertyDiagnostic>>;

interface MetadataPresentation {
	readonly sourceVersion?: string;
	readonly state: 'neutral' | 'valid' | 'invalid';
	readonly tooltip: string;
	readonly fields: PropertyDiagnostics;
}
const neutral: MetadataPresentation = { state: 'neutral', tooltip: 'Code Style: нет актуального результата проверки.', fields: {} };

export function metadataPresentation(target: PresentationTarget): MetadataPresentation {
	const service = getCodeStyleService();
	if (!service) { return neutral; }
	try {
		const { pairStates, issues } = service.getIssues({ ...target, ruleId, status: 'current' }, { includeScans: false });
		const pairs = pairStates.filter(pair => canonicalFileUri(pair.uri) === target.uri);
		if (pairs.length !== 1) { return neutral; }
		const [pair] = pairs;
		if (pair.stale || pair.status !== 'completed' || !pair.checkedPropertyKeys?.length) { return neutral; }
		const findings = issues.filter(issue => issue.targetKey === pair.targetKey && issue.sourceKey === pair.sourceKey);
		const fields: Record<string, PropertyDiagnostic> = {};
		for (const key of pair.checkedPropertyKeys) {
			fields[key] = { state: 'valid', tooltip: validHint };
		}
		for (const issue of findings) {
			for (const diff of issue.propertyDifferences ?? []) {
				if (fields[diff.propertyKey]) {
					fields[diff.propertyKey] = { state: 'invalid', tooltip: `Сохранённое значение. ${diff.message}` };
				}
			}
		}
		return {
			sourceVersion: pair.sourceVersion,
			state: findings.length ? 'invalid' : 'valid',
			tooltip: findings.length ? findings.map(issue => issue.message).join('\n') : 'Code Style: свойства общего модуля проверены.',
			fields,
		};
	} catch (error) {
		logger.warn(`Не удалось получить результат Code Style: ${String(error)}`);
		return neutral;
	}
}

/** A webview may still show an earlier save while its file watcher is re-reading the DTO. */
export function savedPropertyDiagnostics(target: PresentationTarget, displayedVersion?: string): PropertyDiagnostics {
	const result = metadataPresentation(target);
	return displayedVersion && result.sourceVersion === displayedVersion ? result.fields : {};
}

/** Only deliver changes for this rule. URI keys use the same normalization as the store. */
export function onMetadataPresentationChange(listener: (uris: ReadonlySet<string>, event: StoreChange) => void): vscode.Disposable {
	return getCodeStyleService()?.onDidChangeIssues(event => {
		if (!event.ruleIds.length || event.ruleIds.includes(ruleId)) {
			listener(new Set(event.uris.map(canonicalFileUri)), event);
		}
	}) ?? new vscode.Disposable(() => undefined);
}

/** One tinted base per theme and state. Unique basenames also distinguish the existing support badge cache. */
export class MetadataTreePresentation {
	private readonly icons = new Map<string, ThemedIcon | undefined>();
	private readonly rendered = new Map<string, Set<MetadataLeafTreeItem>>();

	constructor(private readonly context: vscode.ExtensionContext, refresh: (leaf: MetadataLeafTreeItem) => void) {
		context.subscriptions.push(onMetadataPresentationChange((uris, event) => {
			for (const uri of uris) {
				for (const leaf of this.rendered.get(uri) ?? []) {
					if (leaf.presentationTarget && event.projectKeys.includes(leaf.presentationTarget.projectKey)) {
						refresh(leaf);
					}
				}
			}
		}));
	}

	clearRenderedItems(): void { this.rendered.clear(); }

	decorate(item: MetadataLeafTreeItem): vscode.TreeItem {
		const target = item.presentationTarget;
		if (!target) { return item; }
		let items = this.rendered.get(target.uri);
		if (!items) {
			items = new Set();
			this.rendered.set(target.uri, items);
		}
		items.add(item);
		const { state, tooltip } = metadataPresentation(target);
		let icon = item.iconPath;
		if (state !== 'neutral') {
			const base = this.tintedIcon(state);
			if (base) { icon = supportIcon(base, item.support ?? ''); }
		}
		// TreeItem may expose properties through its prototype. Preserve every original attribute.
		return Object.assign(Object.create(item) as vscode.TreeItem, {
			iconPath: icon, tooltip: item.tooltip ? `${item.tooltip}\n${tooltip}` : tooltip,
		});
	}

	private tintedIcon(state: 'valid' | 'invalid'): ThemedIcon | undefined {
		if (this.icons.has(state)) { return this.icons.get(state); }
		const original = path.join(this.context.extensionUri.fsPath, 'resources', 'metadata-tree-icons');
		const output = path.join(this.context.globalStorageUri.fsPath, 'metadata-tree-icons', 'code-style');
		try {
			const variant = (theme: 'light' | 'dark'): vscode.Uri => {
				const base = path.join(original, theme === 'dark' ? 'dark' : '', 'commonModule.svg');
				const color = theme === 'dark'
					? (state === 'valid' ? '#73C991' : '#F48771')
					: (state === 'valid' ? '#187339' : '#B3261E');
				const svg = fs.readFileSync(base, 'utf8').replace(/fill="#[0-9A-Fa-f]{6}"/, `fill="${color}"`);
				const file = path.join(output, theme, `commonModule-${state}.svg`);
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, svg);
				return vscode.Uri.file(file);
			};
			const icon = { light: variant('light'), dark: variant('dark') };
			this.icons.set(state, icon);
			return icon;
		} catch (error) {
			this.icons.set(state, undefined);
			logger.warn(`Не удалось перекрасить пиктограмму общего модуля: ${String(error)}`);
			return undefined;
		}
	}
}
