import * as vscode from 'vscode';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../../shared/webviewTemplate';
import type { RuleSettingsPatch } from '../core/types';
import { GROUPS } from './issuesTreeModel';
import { RuleOptionDraft } from './ruleOptionDraft';
import { classificationLabel } from './rulePresentation';
import type { SettingsRuleNode } from './settingsTreeModel';
import type { SettingsTreeProvider } from './settingsTreeProvider';

export const propertiesViewId = '1c-platform-tools-code-style-rule-properties';
export const settingsViewId = '1c-platform-tools-code-style-settings';
const propertiesKey = '1c-platform-tools.codeStyle.settings.propertiesOpen';
const fields = [
	{ key: 'area', label: 'Область проверки' },
	{ key: 'category', label: 'Категория' },
	{ key: 'severity', label: 'Уровень важности' },
] as const;

interface Session {
	readonly id: number;
	node: SettingsRuleNode;
	patch: RuleSettingsPatch;
	options: RuleOptionDraft;
	editId: number;
	saving: boolean;
	error?: string;
}

function isDirty(session: Session): boolean { return session.options.dirty || Object.keys(session.patch).length > 0; }

export class RuleSettingsView implements vscode.WebviewViewProvider, vscode.Disposable {
	private session?: Session;
	private nextId = 0;
	private view?: vscode.WebviewView;
	private viewListeners?: vscode.Disposable;

	constructor(private readonly extensionUri: vscode.Uri, private readonly tree: SettingsTreeProvider) {
		void vscode.commands.executeCommand('setContext', propertiesKey, false);
	}

	async open(projectKey: string, ruleId: string): Promise<void> {
		const node = this.tree.ruleFor(projectKey, ruleId);
		if (!node || this.session?.saving) { return; }
		const session: Session = { id: ++this.nextId, node, patch: {}, options: new RuleOptionDraft(), editId: 0, saving: false };
		this.session = session;
		await vscode.commands.executeCommand('setContext', propertiesKey, true);
		if (this.session === session) {
			this.publish();
			await vscode.commands.executeCommand(propertiesViewId + '.focus');
		}
	}

	async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
		this.viewListeners?.dispose();
		this.view = view;
		const webview = view.webview;
		const root = vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview', 'codeStyle');
		webview.options = { enableScripts: true, localResourceRoots: [root] };
		this.viewListeners = vscode.Disposable.from(
			webview.onDidReceiveMessage((message: unknown) => this.onMessage(message)),
			view.onDidDispose(() => {
				this.view = undefined;
				this.viewListeners?.dispose();
			}),
		);
		const template = await loadWebviewTemplate(this.extensionUri, 'codeStyle/rule-settings.html');
		if (this.view !== view) { return; }
		webview.html = fillWebviewTemplate(template, {
			CSP_SOURCE: webview.cspSource,
			CSS_URI: webview.asWebviewUri(vscode.Uri.joinPath(root, 'rule-settings.css')).toString(),
			SCRIPT_URI: webview.asWebviewUri(vscode.Uri.joinPath(root, 'rule-settings.js')).toString(),
		});
	}

	refresh(): void {
		const session = this.session;
		if (!session) { return; }
		const node = this.tree.ruleFor(session.node.projectKey, session.node.rule.id);
		if (!node || node.rule.origin !== session.node.rule.origin ||
			JSON.stringify(node.rule.options ?? {}) !== JSON.stringify(session.node.rule.options ?? {})) {
			void this.close(false);
			return;
		}
		session.node = session.saving || isDirty(session) ? { ...node, settings: session.node.settings } : node;
		this.publish();
	}

	private publish(): void {
		const session = this.session;
		if (!this.view || !session) { return; }
		const { node, patch, saving, error } = session;
		void this.view.webview.postMessage({
			type: 'state', sessionId: session.id, projectName: this.tree.projectName, ruleTitle: node.rule.title,
			origin: node.rule.origin, dirty: isDirty(session), saving, error,
			options: session.options.fields(node), invalid: session.options.invalid, editId: session.editId,
			fields: fields.map(({ key, label }) => ({
				key, label, saved: node.settings[key], value: patch[key] ?? node.settings[key],
				editable: node.rule.origin === 'user' || key === 'severity',
				options: GROUPS[key].map(value => ({ value, label: classificationLabel(value) })),
			})),
		});
	}

	private async onMessage(message: unknown): Promise<void> {
		if (!message || typeof message !== 'object' || !('type' in message)) { return; }
		if (message.type === 'ready') { this.publish(); return; }
		const session = this.session;
		if (!session || !('sessionId' in message) || message.sessionId !== session.id) { return; }
		if (session.saving) { this.publish(); return; }
		if (message.type === 'change' && 'key' in message && 'value' in message) {
			const field = fields.find(({ key }) => key === message.key);
			if (!field || (session.node.rule.origin === 'builtin' && field.key !== 'severity')) { return; }
			const value = GROUPS[field.key].find(option => option === message.value);
			if (!value) { return; }
			const patch = { ...session.patch, [field.key]: value };
			if (value === session.node.settings[field.key]) { delete patch[field.key]; }
			session.patch = patch;
		} else if (message.type === 'optionChange' && 'key' in message && 'value' in message) {
			const editId = 'editId' in message ? message.editId : undefined;
			if (editId !== undefined && (typeof editId !== 'number' || !Number.isSafeInteger(editId) || editId <= session.editId)) { return; }
			if (!session.options.change(session.node, message.key, message.value,
				'valueAsNumber' in message ? message.valueAsNumber : undefined)) { return; }
			if (editId !== undefined) { session.editId = editId; }
		} else if (Object.keys(message).length === 2) {
			if (message.type === 'save' && isDirty(session) && !session.options.invalid) { await this.save(session); }
			if (message.type === 'back') {
				if (isDirty(session)) {
					const discard = await vscode.window.showWarningMessage(
						'Есть несохранённые изменения. Вернуться к списку без сохранения?',
						{ modal: true }, 'Не сохранять',
					);
					if (!discard || this.session !== session || session.saving) { return; }
				}
				await this.close(true);
			}
			return;
		} else { return; }
		session.error = undefined;
		if (isDirty(session)) { this.publish(); } else { this.refresh(); }
	}

	private async save(session: Session): Promise<void> {
		session.saving = true;
		session.error = undefined;
		this.publish();
		try {
			const patch = session.options.dirty ? { ...session.patch, options: session.options.patch() } : session.patch;
			await this.tree.save(session.node.projectKey, [{ ruleId: session.node.rule.id, patch }]);
			session.patch = {};
			session.options = new RuleOptionDraft();
		} catch (error) {
			session.error = `Не удалось сохранить настройки. ${error instanceof Error ? error.message : String(error)}`;
		} finally {
			session.saving = false;
			if (this.session === session) {
				if (session.error) { this.publish(); } else { this.refresh(); }
			}
		}
	}

	private async close(focus: boolean): Promise<void> {
		this.session = undefined;
		await vscode.commands.executeCommand('setContext', propertiesKey, false);
		if (focus && !this.session) { await vscode.commands.executeCommand(settingsViewId + '.focus'); }
	}

	dispose(): void {
		this.viewListeners?.dispose();
		this.view = undefined;
		void this.close(false);
	}
}
