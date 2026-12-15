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

	constructor(private readonly store: Pick<IssueStore, 'onDidChangeProblems' | 'getIssues'>) {
		this.subscription = store.onDidChangeProblems(uris => this.publish(uris));
	}

	private publish(uris: readonly string[]): void {
		if (this.disposed) { return; }
		for (const uri of uris) {
			const issues = this.store.getIssues({ uri, status: 'current' });
			const diagnostics = issues.map((issue) => this.diagnostic(issue));
			const file = vscode.Uri.parse(uri);
			const previous = this.collection.get(file) ?? [];
			if (previous.length !== diagnostics.length || diagnostics.some((item, i) => !sameDiagnostic(item, previous[i]))) {
				this.collection.set(file, diagnostics);
			}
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
