import * as vscode from 'vscode';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';

/** Подключает ресурсы вкладки или палитры свойств из каталога расширения. */
export async function loadPropertyWebviewHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	page: 'metadata-object.html' | 'property-palette.html',
	values: Readonly<Record<string, string>> = {}
): Promise<string> {
	const template = await loadWebviewTemplate(extensionUri, page);
	const root = vscode.Uri.joinPath(extensionUri, 'resources', 'webview');
	return fillWebviewTemplate(template, {
		...values,
		CSP_SOURCE: webview.cspSource,
		WEBVIEW_URI: webview.asWebviewUri(root).toString(),
	});
}
