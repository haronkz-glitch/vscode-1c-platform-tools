const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const extensionId = 'yellow-hammer.1c-platform-tools';
const pathKey = file => process.platform === 'win32' ? file.toLowerCase() : file;

// Invoked by VS Code's Extension Host; observes the installed bundle's real Worker messages.
exports.run = async function () {
	const vscode = require('vscode');
	const extension = vscode.extensions.getExtension(extensionId);
	assert.ok(extension);
	assert.equal(path.dirname(extension.extensionPath), process.env.SMOKE_EXTENSIONS);
	for (const name of ['src', 'node_modules', 'out/test']) {
		await assert.rejects(fs.access(path.join(extension.extensionPath, name)), { code: 'ENOENT' });
	}
	await fs.access(path.join(extension.extensionPath, 'out/codeStyle/worker.js'));
	await extension.activate();
	const root = process.env.SMOKE_WORKSPACE;
	const extensionRoot = path.join(root, 'src', 'cfe', 'ScopeExt');
	const scoped = process.env.SMOKE_SOURCE_SCOPE === '1';
	const insideExtension = uri => pathKey(uri.fsPath).startsWith(pathKey(extensionRoot) + path.sep);
	async function verify(expectExtension) {
		let codes, modules, extensionIssues;
		const deadline = Date.now() + 60_000;
		do {
			const diagnostics = vscode.languages.getDiagnostics().map(([uri, items]) =>
				[uri, items.filter(item => item.source === '1C Code Style')]);
			const main = diagnostics.filter(([uri]) => !insideExtension(uri));
			codes = new Set(main.flatMap(([, items]) => items.map(item => item.code)));
			modules = new Set(main.filter(([, items]) => items.some(item => item.code === 'block-blank-lines'))
				.map(([uri]) => path.basename(uri.fsPath).toLowerCase()));
			extensionIssues = diagnostics.filter(([uri]) => insideExtension(uri)).flatMap(([, items]) => items);
			if (codes.has('block-blank-lines') && codes.has('common-module-type') &&
				['module.bsl', 'fallback.bsl'].every(file => modules.has(file)) &&
				(expectExtension ? extensionIssues.some(item => item.code === 'block-blank-lines') : !extensionIssues.length)) {
				console.log('Installed VSIX Problems:', [...codes], 'extension issues:', extensionIssues.length);
				return;
			}
			await delay(100);
		} while (Date.now() < deadline);
		assert.fail('Unexpected diagnostics: ' + JSON.stringify({ codes: [...codes], modules: [...modules], extensionIssues: extensionIssues.length }));
	}
	await verify(scoped);
	if (scoped) {
		await vscode.commands.executeCommand('1c-platform-tools-code-style-settings.focus');
		const projectKey = pathKey(root);
		const sourceKey = `${projectKey}|extension|designer|${pathKey(extensionRoot)}`;
		const config = vscode.workspace.getConfiguration('1c-platform-tools');
		await config.update('codeStyle.projectDisabledSources', { [projectKey]: [sourceKey] }, vscode.ConfigurationTarget.Global);
		await verify(false);
		const { Worker } = require('node:worker_threads');
		const send = Worker.prototype.postMessage;
		const fire = vscode.EventEmitter.prototype.fire;
		const assigned = [];
		let runId, terminal;
		Worker.prototype.postMessage = function (message, ...rest) {
			const target = message?.type === 'execute' && message.task?.target;
			if (target?.projectKey === projectKey) { assigned.push(target); }
			return send.call(this, message, ...rest);
		};
		vscode.EventEmitter.prototype.fire = function (event) {
			if (event?.projectKey === projectKey && event.requested?.mode === 'full' && !event.requested.sourceKeys) {
				if (event.status === 'queued') { runId = event.runId; }
				if (runId && event.runId === runId && event.status !== 'queued' && event.status !== 'running') { terminal = event; }
			}
			return fire.call(this, event);
		};
		try {
			await config.update('codeStyle.scanOnSave', false, vscode.ConfigurationTarget.Global);
			await config.update('codeStyle.scanOnSave', true, vscode.ConfigurationTarget.Global);
			const deadline = Date.now() + 30_000;
			while (!terminal && Date.now() < deadline) { await delay(100); }
			assert.equal(terminal?.status, 'completed', JSON.stringify(terminal));
			assert.deepEqual(assigned.map(target => target.sourceKind).sort(), ['bsl', 'bsl', 'metadata']);
			assert.ok(assigned.every(target => target.sourceKey !== sourceKey));
			console.log('Installed VSIX restricted Worker assignments:', assigned.length);
			await verify(false);
		} finally {
			vscode.EventEmitter.prototype.fire = fire;
			Worker.prototype.postMessage = send;
		}
		await config.update('codeStyle.projectDisabledSources', {}, vscode.ConfigurationTarget.Global);
		await verify(true);
	}
};

async function launch() {
	const { runTests } = require('@vscode/test-electron');
	const [executable, installedDir, mode] = process.argv.slice(2);
	assert.ok(executable && installedDir && process.env.MD_SPARROW_JAR && process.env.MD_SPARROW_JAVA,
		'Expected VS Code executable, isolated extensions-dir, MD_SPARROW_JAR and MD_SPARROW_JAVA.');
	const extensions = path.resolve(installedDir);
	const installed = (await fs.readdir(extensions)).find(folder => folder.startsWith(extensionId + '-'));
	assert.ok(installed);
	const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'Code Style VSIX тест '));
	const profile = path.join(temp, 'profile');
	const harness = path.join(temp, 'harness');
	const workspace = path.join(temp, 'Проект');
	async function write(filename, content) {
		await fs.mkdir(path.dirname(filename), { recursive: true });
		await fs.writeFile(filename, content);
	}
	try {
		await write(path.join(harness, 'package.json'), JSON.stringify({ name: 'vsix-smoke', publisher: 'test',
			version: '1.0.0', engines: { vscode: '*' } }));
		await write(path.join(profile, 'User/globalStorage', extensionId, 'code-style/user-rules/installed.cjs'),
			await fs.readFile(path.join(extensions, installed, 'user-rules/block-blank-lines.js')));
		await write(path.join(profile, 'User/settings.json'), JSON.stringify({
			'1c-platform-tools.components.path.metadataJar': path.resolve(process.env.MD_SPARROW_JAR),
			'1c-platform-tools.components.path.java': path.resolve(process.env.MD_SPARROW_JAVA),
		}));
		const header = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21">';
		const main = mode === 'scope' ? path.join(workspace, 'src/cf') : workspace;
		await write(path.join(main, 'Configuration.xml'), header +
			'<Configuration uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60001"><Properties><Name>RulesDemo</Name>' +
			'<UsePurposes><v8:Value xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
			'xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xsi:type="app:ApplicationUsePurpose">' +
			'MobilePlatformApplication</v8:Value></UsePurposes>' +
			'<ScriptVariant>English</ScriptVariant></Properties><ChildObjects><CommonModule>General</CommonModule></ChildObjects></Configuration></MetaDataObject>');
		await write(path.join(main, 'CommonModules/General.xml'), header +
			'<CommonModule uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60002"><Properties><Name>General</Name>' +
			'<Server>true</Server><ClientOrdinaryApplication>true</ClientOrdinaryApplication><ServerCall>true</ServerCall>' +
			'<ReturnValuesReuse>DontUse</ReturnValuesReuse></Properties></CommonModule></MetaDataObject>');
		const moduleText = ['Процедура Пример()', ...Array(4).fill('    Действие();'), 'КонецПроцедуры', ''].join('\n');
		await write(path.join(main, 'CommonModules/General/Ext/Module.bsl'), '\uFEFF' + moduleText);
		await write(path.join(main, 'CommonModules/General/Ext/Fallback.bsl'), moduleText);
		if (mode === 'scope') {
			await write(path.join(workspace, 'packagedef'), 'Описание.Имя("code-style-scope");\n');
			const ext = path.join(workspace, 'src/cfe/ScopeExt');
			await write(path.join(ext, 'Configuration.xml'), header +
				'<Configuration uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60003"><Properties><Name>ScopeExt</Name>' +
				'<ObjectBelonging>Adopted</ObjectBelonging></Properties><ChildObjects><CommonModule>Second</CommonModule>' +
				'</ChildObjects></Configuration></MetaDataObject>');
			await write(path.join(ext, 'CommonModules/Second.xml'), header +
				'<CommonModule uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60004"><Properties><Name>Second</Name></Properties></CommonModule></MetaDataObject>');
			await write(path.join(ext, 'CommonModules/Second/Ext/Module.bsl'), '\uFEFF' + moduleText);
		}
		const launchOptions = { vscodeExecutablePath: path.resolve(executable), extensionDevelopmentPath: harness, extensionTestsPath: __filename,
			launchArgs: [workspace, '--extensions-dir=' + extensions, '--user-data-dir=' + profile],
			extensionTestsEnv: { SMOKE_EXTENSIONS: extensions, SMOKE_WORKSPACE: workspace,
				...(mode === 'scope' && { SMOKE_SOURCE_SCOPE: '1' }) } };
		if (mode !== 'scope') { await runTests(launchOptions); }
		await runTests(launchOptions);
	} finally { await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 }); }
}
if (require.main === module) { launch().catch(error => { console.error(error); process.exitCode = 1; }); }
