import type { StoreClient } from '../workers/storeClient';
import * as vscode from 'vscode';
import type { IssueStore } from '../core/issueStore';
import type { Issue } from '../contracts/diagnostics';

function sameDiagnostic(a: vscode.Diagnostic, b: vscode.Diagnostic): boolean {
	const left = a.relatedInformation ?? [], right = b.relatedInformation ?? [];
	return a.code === b.code && a.severity === b.severity && a.message === b.message && a.range.isEqual(b.range) &&
		left.length === right.length && left.every(({ location, message }, i) => message === right[i].message &&
			location.uri.toString() === right[i].location.uri.toString() && location.range.isEqual(right[i].location.range));
}

/** A separate Problems collection; syntax-check diagnostics are not touched. */
export class CodeStyleProblemsPublisher implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('1c-code-style');
	private readonly subscription: vscode.Disposable;
	private disposed = false;
	private readonly projects = new WeakMap<vscode.Diagnostic, string>();
	private readonly pending = new Map<string, Promise<readonly Issue[]>>();

	constructor(private readonly store: Pick<IssueStore, 'onDidChangeProblems' | 'getIssues'> | StoreClient) {
		this.subscription = vscode.Disposable.from(store.onDidChangeProblems(uris => this.publish(uris)),
			...('onAvailability' in store ? [
				store.onAvailability(() => { this.pending.clear(); this.collection.clear(); }),
				store.onRulesInvalidated(({ ruleIds, projectKey }) => this.removeRules(ruleIds, projectKey)),
			] : []));
	}

	private removeRules(ruleIds: ReadonlySet<string>, projectKey?: string): void {
		// Replace even in-flight first publications which are not yet in the collection.
		this.publish([...this.pending.keys()]);
		const changes: [vscode.Uri, vscode.Diagnostic[]][] = [];
		this.collection.forEach((uri, current) => {
			const remaining = current.filter(diagnostic => typeof diagnostic.code !== 'string' || !ruleIds.has(diagnostic.code) ||
				projectKey !== undefined && this.projects.get(diagnostic) !== projectKey);
			if (remaining.length !== current.length) { changes.push([uri, remaining]); }
		});
		if (changes.length) { this.collection.set(changes); }
	}

	private publish(uris: readonly string[]): void {
		if (this.disposed) { return; }
		for (const uri of uris) {
			const issues = this.store.getIssues({ uri, status: 'current' });
			if (issues instanceof Promise) {
				this.pending.set(uri, issues);
				void issues.then(value => {
					if (!this.disposed && this.pending.get(uri) === issues) { this.apply(uri, value); }
				}, () => {}).finally(() => { if (this.pending.get(uri) === issues) { this.pending.delete(uri); } });
			} else { this.apply(uri, issues); }
		}
	}
	private apply(uri: string, issues: readonly Issue[]) {
		const diagnostics = issues.map((issue) => this.diagnostic(issue));
		const file = vscode.Uri.parse(uri);
		const previous = this.collection.get(file) ?? [];
		if (previous.length !== diagnostics.length || diagnostics.some((item, i) =>
			this.projects.get(previous[i]) !== issues[i].projectKey || !sameDiagnostic(item, previous[i]))) {
			this.collection.set(file, diagnostics);
		}
	}
	private diagnostic(issue: Issue): vscode.Diagnostic {
		const location = issue.location;
		const range = new vscode.Range(
			location.range.start.line, location.range.start.character,
			location.range.end.line, location.range.end.character
		);
		const severity: Record<Issue['severity'], vscode.DiagnosticSeverity> = {
			error: vscode.DiagnosticSeverity.Error,
			warning: vscode.DiagnosticSeverity.Warning,
			information: vscode.DiagnosticSeverity.Information,
			hint: vscode.DiagnosticSeverity.Hint,
		};
		const diagnostic = new vscode.Diagnostic(range, issue.message, severity[issue.severity]);
		this.projects.set(diagnostic, issue.projectKey);
		diagnostic.code = issue.ruleId;
		diagnostic.source = '1C Code Style';
		if (issue.relatedLocations?.length) {
			diagnostic.relatedInformation = issue.relatedLocations.map((related) =>
				new vscode.DiagnosticRelatedInformation(
					new vscode.Location(vscode.Uri.parse(related.uri), new vscode.Range(
						related.range.start.line, related.range.start.character,
						related.range.end.line, related.range.end.character
					)), 'Связанное место'
				));
		}
		return diagnostic;
	}
	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.subscription.dispose();
		this.collection.dispose();
	}
}
