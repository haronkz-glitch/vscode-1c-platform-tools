import * as path from 'node:path';
import * as vscode from 'vscode';
import { ensureWorkspaceTrusted } from '../../../shared/workspaceTrust';
import type { UserRuleLoader } from '../userRules/userRuleLoader';

const confirmImport = 'Загрузить и разрешить выполнение';

export function registerUserRuleImport(loader: Pick<UserRuleLoader, 'importScript'>): vscode.Disposable {
	let importing = false;
	return vscode.commands.registerCommand('1c-platform-tools.codeStyle.importScript', async () => {
		if (importing || !ensureWorkspaceTrusted('загрузка скрипта Code Style')) { return; }
		importing = true;
		let fileName: string | undefined;
		try {
			const [uri] = await vscode.window.showOpenDialog({
				title: 'Загрузить скрипт Code Style',
				openLabel: 'Загрузить',
				canSelectFiles: true,
				canSelectFolders: false,
				canSelectMany: false,
				filters: { JavaScript: ['js', 'cjs'] },
			}) ?? [];
			if (!uri) { return; }

			fileName = path.basename(uri.fsPath);
			const answer = await vscode.window.showWarningMessage(`Загрузить скрипт «${fileName}»?`, {
				modal: true,
				detail: 'Скрипт выполняется с правами расширения. Загружайте только доверенные файлы. '
					+ 'Сохранённая копия будет автоматически загружаться в следующих доверенных сеансах.',
			}, confirmImport);
			if (answer !== confirmImport) { return; }

			const { title } = await loader.importScript(uri);
			void vscode.window.showInformationMessage(`Правило загружено: ${title}`);
		} catch (error) {
			const name = fileName ? ` «${fileName}»` : ' Code Style';
			const reason = (error instanceof Error ? error.message : String(error)).split(/\r?\n/, 1)[0].slice(0, 400);
			void vscode.window.showErrorMessage(`Не удалось загрузить скрипт${name}. ${reason}`);
		} finally {
			importing = false;
		}
	});
}
