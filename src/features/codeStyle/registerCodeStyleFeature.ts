import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { isWorkspaceTrusted, onWorkspaceTrustGranted } from '../../shared/workspaceTrust';
import { registerCodeStyleCommands } from './actions/registerCodeStyleCommands';
import { registerUserRuleImport } from './presentation/registerUserRuleImport';
import { CodeStyleService } from './service';
import { UserRuleLoader } from './userRules/userRuleLoader';
import { UserRuleStorage } from './userRules/userRuleStorage';

const log = logger.scope('code-style');
let active: CodeStyleService | undefined;

/** The feature owns one service per activation; independent failures do not abort bootstrap. */
export function registerCodeStyleFeature(context: vscode.ExtensionContext, publishToProblems?: boolean, pool?: import('./workers/workerPool').WorkerPool): vscode.Disposable {
	if (active) { return new vscode.Disposable(() => undefined); }
	let service: CodeStyleService;
	try {
		service = new CodeStyleService(context, pool, publishToProblems);
	} catch (error) {
		log.error(`Code Style не инициализирован: ${error instanceof Error ? error.stack ?? error.message : error}`);
		return new vscode.Disposable(() => undefined);
	}
	active = service;
	const resources: vscode.Disposable[] = [service];
	try {
		resources.push(registerCodeStyleCommands(service));
	} catch (error) {
		log.error(`Не удалось зарегистрировать команды Code Style: ${error instanceof Error ? error.stack ?? error.message : error}`);
	}
	try {
		const loader = new UserRuleLoader(new UserRuleStorage(context.globalStorageUri), service);
		resources.push(loader);
		resources.push(registerUserRuleImport(loader));
		let restoreStarted = false;
		const restore = async () => {
			if (restoreStarted || active !== service || !isWorkspaceTrusted()) { return; }
			restoreStarted = true;
			let warning: string | undefined;
			try {
				const { errors, needsMigration } = await loader.restore();
				if (errors.length > 0) {
					warning = `Не удалось восстановить скрипты Code Style (${errors.length}).`;
					if (needsMigration) { warning += ' Для замены неактивных копий загрузите актуальные скрипты API 3 с теми же ID.'; }
				}
			} catch {
				warning = 'Не удалось прочитать сохранённые скрипты Code Style.';
			}
			if (warning && active === service) {
				void vscode.window.showWarningMessage(`${warning} Подробности в журнале «1C: Platform Tools».`);
			}
		};
		resources.push(onWorkspaceTrustGranted(() => { void restore(); }));
		void restore();
	} catch (error) {
		log.error(`Не удалось подключить загрузку скриптов Code Style: ${error instanceof Error ? error.stack ?? error.message : error}`);
	}
	return new vscode.Disposable(() => {
		if (active !== service) { return; }
		active = undefined;
		for (const resource of resources.reverse()) { resource.dispose(); }
	});
}
export function getCodeStyleService(): CodeStyleService | undefined { return active; }
