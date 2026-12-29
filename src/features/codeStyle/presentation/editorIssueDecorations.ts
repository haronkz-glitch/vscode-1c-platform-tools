import type { StoreClient } from '../workers/storeClient';
import * as vscode from 'vscode';
import { createCache } from '../cache/cache';
import { canonicalFileUri } from '../core/identity';
import type { IssueStore } from '../core/issueStore';
import { SEVERITIES, type Issue, type PositionDto, type RangeDto, type Severity } from '../contracts/diagnostics';
import type { RuleDefinition } from '../contracts/rule';
import { classificationLabel, ruleTooltip } from './rulePresentation';

type Decorations = Record<Severity, vscode.DecorationOptions[]>;
type EditorState = { request?: number; empty: boolean };
type DecorationStore = Pick<IssueStore, 'onDidChangeEditor' | 'getIssues'> |
	Pick<StoreClient, 'onDidChangeEditor' | 'getIssues' | 'onAvailability' | 'available'>;

function bslUri(document: vscode.TextDocument): string | undefined {
	const { uri } = document;
	return uri.scheme === 'file' && /\.bsl$/i.test(uri.fsPath) ? canonicalFileUri(uri.toString()) : undefined;
}

function validPosition(document: vscode.TextDocument, { line, character }: PositionDto): boolean {
	return Number.isSafeInteger(line) && line >= 0 && line < document.lineCount &&
		Number.isSafeInteger(character) && character >= 0 && character <= document.lineAt(line).text.length;
}

function displayRange(document: vscode.TextDocument, { start, end }: RangeDto): vscode.Range | undefined {
	if (!validPosition(document, start) || !validPosition(document, end) ||
		end.line < start.line || (end.line === start.line && end.character < start.character)) { return; }
	if (start.line !== end.line || start.character !== end.character) {
		return new vscode.Range(start.line, start.character, end.line, end.character);
	}
	const { text } = document.lineAt(start.line);
	if (!text.length) { return; }
	let character = Math.min(start.character, text.length - 1);
	if ((text.codePointAt(character - 1) ?? 0) > 0xffff) { character--; }
	const width = (text.codePointAt(character) ?? 0) > 0xffff ? 2 : 1;
	return new vscode.Range(start.line, character, start.line, character + width);
}

function hintColorFor(kind: vscode.ColorThemeKind): string {
	return kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight
		? 'editorHint.border' : 'editorHint.foreground';
}

function decorationType(color: string): vscode.TextEditorDecorationType {
	return vscode.window.createTextEditorDecorationType({
		borderColor: new vscode.ThemeColor(color),
		borderStyle: 'dashed',
		borderWidth: '0 0 1px 0',
		isWholeLine: false,
		rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
	});
}

export class CodeStyleEditorIssueDecorations implements vscode.Disposable {
	private hintColor = hintColorFor(vscode.window.activeColorTheme.kind);
	private readonly types = {
		error: decorationType('editorError.foreground'),
		warning: decorationType('editorWarning.foreground'),
		information: decorationType('editorInfo.foreground'),
		hint: decorationType(this.hintColor),
	};
	private readonly states = new WeakMap<vscode.TextEditor, EditorState>();
	private request = 0;
	private disposed = false;
	private readonly subscriptions: vscode.Disposable;

	constructor(private readonly store: DecorationStore, private readonly getRule: (id: string) => RuleDefinition | undefined) {
		this.subscriptions = vscode.Disposable.from(
			...('onAvailability' in store ? [store.onAvailability(() => this.refresh(vscode.window.visibleTextEditors))] : []),
			store.onDidChangeEditor(uris => this.refresh(vscode.window.visibleTextEditors, uris)),
			vscode.window.onDidChangeVisibleTextEditors(editors => this.refresh(editors)),
			vscode.workspace.onDidChangeTextDocument(({ document }) => {
				if (!document.isDirty) { return; }
				const uri = bslUri(document);
				if (!uri) { return; }
				for (const editor of vscode.window.visibleTextEditors) {
					const state = this.states.get(editor);
					if (state?.empty && state.request === undefined) { continue; }
					if (editor.document === document || bslUri(editor.document) === uri) { this.apply(editor); }
				}
			}),
			vscode.window.onDidChangeActiveColorTheme(({ kind }) => {
				const color = hintColorFor(kind);
				if (color === this.hintColor) { return; }
				this.types.hint.dispose();
				this.types.hint = decorationType(color);
				this.hintColor = color;
				this.refresh(vscode.window.visibleTextEditors);
			}),
		);
		this.refresh(vscode.window.visibleTextEditors);
	}

	private state(editor: vscode.TextEditor): EditorState {
		let state = this.states.get(editor);
		if (!state) {
			state = { empty: false };
			this.states.set(editor, state);
		}
		return state;
	}

	private get available(): boolean { return !('available' in this.store) || this.store.available; }

	private refresh(editors: readonly vscode.TextEditor[], uris?: readonly string[]): void {
		if (!editors.length || this.disposed) { return; }
		const affected = uris && new Set(uris);
		const issuesByUri = createCache((uri: string) => this.store.getIssues({ uri, status: 'current' }));
		const decorationsByDocument = createCache<vscode.TextDocument, Decorations>();
		const hint = this.types.hint;
		for (const editor of editors) {
			const { document } = editor;
			const clear = document.isDirty || !this.available;
			const state = this.states.get(editor);
			if (clear && state?.empty && state.request === undefined) { continue; }
			const uri = bslUri(document);
			if (!uri || (affected && !affected.has(uri))) { continue; }
			if (clear) {
				this.apply(editor);
				continue;
			}
			const issues = issuesByUri.getOrCompute(uri);
			if (issues instanceof Promise) {
				const pending = state ?? this.state(editor);
				const version = document.version;
				const request = pending.request = ++this.request;
				void issues.then(value => {
					if (pending.request !== request) { return; }
					pending.request = undefined;
					if (!this.disposed && this.available && hint === this.types.hint &&
						editor.document === document && !document.isDirty && document.version === version &&
						vscode.window.visibleTextEditors.includes(editor)) {
						this.apply(editor, decorationsByDocument.getOrCompute(document, () => this.buildDecorations(document, value)));
					}
				}, () => { if (pending.request === request) { pending.request = undefined; } });
				continue;
			}
			const decorations = decorationsByDocument.getOrCompute(document, () => this.buildDecorations(document, issues));
			this.apply(editor, decorations);
		}
	}

	private buildDecorations(document: vscode.TextDocument, issues: readonly Issue[]): Decorations {
		const byRange = new Map<string, { range: vscode.Range; severity: Severity; hoverMessage: vscode.MarkdownString[] }>();
		for (const { sourceKind, location, ruleId, severity, message } of issues) {
			if (sourceKind !== 'bsl') { continue; }
			const range = displayRange(document, location.range);
			if (!range) { continue; }
			const key = `${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
			let group = byRange.get(key);
			if (!group) {
				group = { range, severity, hoverMessage: [] };
				byRange.set(key, group);
			}
			if (SEVERITIES.indexOf(severity) < SEVERITIES.indexOf(group.severity)) { group.severity = severity; }
			group.hoverMessage.push(ruleTooltip(ruleId, this.getRule(ruleId), [`1C Code Style · ${classificationLabel(severity)}`, message], false));
		}
		const decorations: Decorations = { error: [], warning: [], information: [], hint: [] };
		for (const { range, severity, hoverMessage } of byRange.values()) {
			decorations[severity].push({ range, hoverMessage });
		}
		return decorations;
	}

	private apply(editor: vscode.TextEditor, decorations?: Decorations): void {
		const state = this.state(editor);
		state.request = undefined;
		if (!decorations && state.empty) { return; }
		let empty = true;
		for (const severity of SEVERITIES) {
			const values = decorations?.[severity] ?? [];
			if (values.length) { empty = false; }
			if (!state.empty || values.length) { editor.setDecorations(this.types[severity], values); }
		}
		state.empty = empty;
	}

	dispose(): void {
		this.disposed = true;
		this.subscriptions.dispose();
		for (const severity of SEVERITIES) { this.types[severity].dispose(); }
	}
}
