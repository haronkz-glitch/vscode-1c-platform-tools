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
					+ 'Код верхнего уровня выполняется до проверки экспорта. '
					+ 'Сохранённая копия будет автоматически загружаться в следующих доверенных сеансах.',
			}, confirmImport);
			if (answer !== confirmImport) { return; }

			const result = await loader.importScript(uri, async ({ ruleId, title, previousVersion, version, inactive }) => {
				const yes: vscode.MessageItem = { title: 'Да' };
				const no: vscode.MessageItem = { title: 'Нет' };
				const cancel: vscode.MessageItem = { title: 'Отмена', isCloseAffordance: true };
				const question = inactive ? 'Заменить неактивную копию актуальным скриптом API 3 с тем же ID?' : 'Вы уверены, что хотите перезаписать правило?';
				const selected = await vscode.window.showWarningMessage(question, {
					modal: true, detail: `«${title}» (${ruleId})\nУстановленная версия: ${previousVersion}\nВыбранная версия: ${version}`
						+ (inactive ? '\nПрежняя копия останется на диске. Совместимые настройки сохранятся.' : ''),
				}, yes, no, cancel);
				return selected === yes;
			});
			if (result.status !== 'cancelled') {
				const message = result.status === 'added' ? 'Правило загружено' : 'Правило обновлено';
				void vscode.window.showInformationMessage(`${message}: ${result.title}`);
			}
		} catch (error) {
			const name = fileName ? ` «${fileName}»` : ' Code Style';
			const reason = (error instanceof Error ? error.message : String(error)).split(/\r?\n/, 1)[0].slice(0, 400);
			void vscode.window.showErrorMessage(`Не удалось загрузить скрипт${name}. ${reason}`);
		} finally {
			importing = false;
		}
	});
}
