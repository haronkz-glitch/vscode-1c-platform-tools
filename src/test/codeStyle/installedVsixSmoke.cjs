const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

const extensionId = 'yellow-hammer.1c-platform-tools';
const userRules = [
	'alignment', 'block-blank-lines', 'bsp-predefined-values', 'bsp-reuse', 'method-description',
	'prefer-platform-methods',
	'query-ambiguous-field', 'read-attributes-by-reference', 'right-delete', 'right-interactive-delete',
	'right-predefined-data-deletion', 'right-related-role-consistency', 'right-subordinate-register-update',
	'temp-table-index', 'virtual-table-filters',
];
const pathKey = file => process.platform === 'win32' ? file.toLowerCase() : file;
const exec = promisify(execFile);

const git = (root, ...args) => exec('git', ['-C', root, ...args], { windowsHide: true });
const moduleText = (lines = 4) =>
	['Процедура Пример()', ...Array(lines).fill('    Действие();'), 'КонецПроцедуры', ''].join('\n');

async function waitFor(check, label) {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const value = await check();
		if (value) { return value; }
		await delay(100);
	}
	assert.fail(label);
}

async function verifyChanges(vscode, extension, root) {
	const metadata = path.join(root, 'CommonModules/General.xml');
	const module = path.join(root, 'CommonModules/General/Ext/Module.bsl');
	const neighbor = path.join(root, 'CommonModules/General/Ext/Fallback.bsl');
	const modeKey = 'codeStyle.projectCheckModes';
	const projectKey = pathKey(root);
	const persistedMode = () => vscode.workspace.getConfiguration('1c-platform-tools').get(modeKey)?.[projectKey];
	const diagnostics = () => vscode.languages.getDiagnostics().filter(([, items]) => items.some(item => item.source === '1C Code Style'))
		.map(([uri]) => pathKey(uri.fsPath)).sort();
	const expectProblems = files => {
		const expected = files.map(pathKey).sort();
		return waitFor(() => JSON.stringify(diagnostics()) === JSON.stringify(expected),
			`Expected Problems on ${expected.join(', ')}; see installed smoke phase`);
	};
	const assigned = [];
	const { Worker } = require('node:worker_threads');
	const send = Worker.prototype.postMessage;
	const load = Module._load;
	let settings, settingsView, issuesView;
	Worker.prototype.postMessage = function (message, ...rest) {
		const target = message?.type === 'execute' && message.task?.target;
		if (target?.projectKey === projectKey) { assigned.push(target); }
		return send.call(this, message, ...rest);
	};
	// The installed bundle has no public Code Style API. Capture its actual TreeView provider.
	Module._load = function (id, parent, ...rest) {
		const result = load.call(this, id, parent, ...rest);
		if (id !== 'vscode' || !pathKey(parent?.filename ?? '').startsWith(pathKey(extension.extensionPath) + path.sep)) { return result; }
		const createTreeView = (viewId, options) => {
			const view = result.window.createTreeView(viewId, options);
			if (viewId === '1c-platform-tools-code-style-settings') {
				settings = options.treeDataProvider;
				settingsView = view;
			}
			if (viewId === '1c-platform-tools-code-style-issues') { issuesView = view; }
			return view;
		};
		const window = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(result.window),
			createTreeView: { value: createTreeView, enumerable: true } });
		return Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(result), window: { value: window, enumerable: true } });
	};
	try {
		assert.equal(extension.isActive, false, 'The installed extension activated before the test intercepted its views');
		await extension.activate();
		assert.ok(settings && settingsView && issuesView, 'Installed Code Style views did not register');
		await git(root, 'restore', '--', 'Configuration.xml');
		await vscode.commands.executeCommand('1c-platform-tools.projects.refresh');
		await vscode.commands.executeCommand('1c-platform-tools-code-style-settings.focus');
		const row = mode => waitFor(async () => {
			const children = await settings.getChildren();
			const [node] = children;
			const gitState = mode === 'changes' ? 'available' : 'unavailable';
			if (node?.kind !== 'checkMode' || node.mode !== mode || node.gitState !== gitState) { return undefined; }
			assert.equal(children[1]?.kind, 'scope');
			const item = settings.getTreeItem(node);
			assert.equal(item.label, 'Режим проверки');
			assert.equal(item.description, mode === 'all' ? 'Весь проект' : 'Текущие изменения');
			assert.equal(item.checkboxState, undefined);
			return item;
		}, `The installed Settings tree did not show ${mode}`);
		const toggle = item => vscode.commands.executeCommand(item.command.command, ...item.command.arguments);
		if (process.env.SMOKE_REOPEN === '1') {
			await row('changes');
			assert.equal(persistedMode(), 'changes');
			await waitFor(() => issuesView.description === 'Нет текущих изменений', 'Git clean state after reopen');
			await expectProblems([]);
			await toggle(await row('changes'));
			await row('all');
			await expectProblems([module, metadata, neighbor]);
			console.log('Installed VSIX restored changes after reopen and all restored three Problems files.');
			return;
		}
		await expectProblems([metadata, neighbor]);
		await toggle(await row('all'));
		await row('changes');
		assert.equal(persistedMode(), 'changes');
		await waitFor(() => issuesView.description === 'Нет текущих изменений', 'The clean project was not reported');
		await expectProblems([]);
		assigned.length = 0;
		const file = vscode.Uri.file(module);
		const document = await vscode.workspace.openTextDocument(file);
		const edit = new vscode.WorkspaceEdit();
		edit.replace(file, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), moduleText());
		assert.equal(await vscode.workspace.applyEdit(edit), true);
		assert.equal(await document.save(), true);
		await fs.appendFile(metadata, '\n');
		await expectProblems([module, metadata]);
		const bsl = vscode.languages.getDiagnostics(file).filter(item => item.code === 'block-blank-lines');
		assert.deepEqual(bsl.map(item => item.range.start.line), [0, 5]);
		const targets = assigned.map(target => [target.sourceKind, pathKey(vscode.Uri.parse(target.uri).fsPath)]);
		assert.deepEqual([...new Set(targets.map(item => item.join('|')))].sort(),
			[`bsl|${pathKey(module)}`, `metadata|${pathKey(metadata)}`]);
		await git(root, 'add', '--', path.relative(root, module));
		await git(root, 'commit', '-m', 'Commit only the module');
		await expectProblems([metadata]);
		await git(root, 'add', '--', path.relative(root, metadata));
		await git(root, 'commit', '-m', 'Commit the metadata');
		await expectProblems([]);
		await waitFor(() => issuesView.description === 'Нет текущих изменений', 'The commit did not report a clean project');
		console.log('Installed VSIX changes assigned two targets, published both unchanged BSL boundaries, and removed Problems after both commits.');
	} finally {
		Module._load = load;
		Worker.prototype.postMessage = send;
	}
}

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
	const root = process.env.SMOKE_WORKSPACE;
	if (process.env.SMOKE_CHECK_CHANGES === '1') { return verifyChanges(vscode, extension, root); }
	await extension.activate();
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
	const problems = process.env.SMOKE_PROBLEMS === '1';
	if (scoped || problems) { await verify(scoped); }
	if (!scoped) {
		await vscode.commands.executeCommand('1c-platform-tools-code-style-issues.focus');
		const command = async (name, params) => {
			const response = await vscode.commands.executeCommand('1c-platform-tools.codeStyle.' + name, { wait: true, params });
			assert.ok(response.success, response.stderr);
			assert.doesNotMatch(JSON.stringify(response.data), /"(documentation|changes)":/);
			return response.data.result;
		};
		const { rules } = await waitFor(async () => {
			const result = await command('manage', { action: 'getSettings', section: 'rules' });
			return result.rules?.filter(rule => rule.origin === 'user').length === userRules.length && result;
		}, 'Installed scripts were not restored');
		assert.deepEqual(rules.filter(rule => rule.origin === 'user').map(rule => rule.ruleId).sort(), userRules);
		const issues = await waitFor(async () => {
			const result = await command('getIssues', { action: 'listIssues' });
			return result.status === 'ready' && result;
		}, 'Installed Code Style issue snapshot did not become ready');
		assert.ok(issues.items.some(item => item.ruleId === 'common-module-type'));
		const bsl = issues.items.filter(item => item.ruleId === 'block-blank-lines');
		assert.deepEqual(bsl.map(item => [path.basename(item.file).toLowerCase(), item.range.start.line]).sort(),
			[['fallback.bsl', 1], ['fallback.bsl', 6], ['module.bsl', 1], ['module.bsl', 6]]);
		if (!problems) {
			assert.ok(!vscode.languages.getDiagnostics().some(([, items]) => items.some(item => item.source === '1C Code Style')));
		}
		console.log('Installed VSIX Code Style commands returned all user rules and both BSL boundaries per module.');
	}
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
	assert.ok([undefined, 'problems', 'scope', 'changes'].includes(mode), 'Unexpected smoke mode: ' + mode);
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
		for (const id of ['scope', 'changes'].includes(mode) ? ['block-blank-lines'] : userRules) {
			await write(path.join(profile, 'User/globalStorage', extensionId, 'code-style/user-rules/current', id + '.cjs'),
				await fs.readFile(path.join(extensions, installed, 'user-rules', id + '.js')));
		}
		await write(path.join(profile, 'User/settings.json'), JSON.stringify({
			'extensions.autoUpdate': false,
			'extensions.autoCheckUpdates': false,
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
		await write(path.join(main, 'CommonModules/General/Ext/Module.bsl'), '\uFEFF' + moduleText(mode === 'changes' ? 3 : 4));
		await write(path.join(main, 'CommonModules/General/Ext/Fallback.bsl'), moduleText());
		if (mode === 'scope') {
			await write(path.join(workspace, 'packagedef'), 'Описание.Имя("code-style-scope");\n');
			const ext = path.join(workspace, 'src/cfe/ScopeExt');
			await write(path.join(ext, 'Configuration.xml'), header +
				'<Configuration uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60003"><Properties><Name>ScopeExt</Name>' +
				'<ObjectBelonging>Adopted</ObjectBelonging></Properties><ChildObjects><CommonModule>Second</CommonModule>' +
				'</ChildObjects></Configuration></MetaDataObject>');
			await write(path.join(ext, 'CommonModules/Second.xml'), header +
				'<CommonModule uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60004"><Properties><Name>Second</Name>' +
				'<ReturnValuesReuse>DontUse</ReturnValuesReuse></Properties></CommonModule></MetaDataObject>');
			await write(path.join(ext, 'CommonModules/Second/Ext/Module.bsl'), '\uFEFF' + moduleText());
		}
		if (mode === 'changes') {
			await git(workspace, 'init', '-q');
			await git(workspace, 'config', 'user.name', 'Code Style Test');
			await git(workspace, 'config', 'user.email', 'code-style@example.invalid');
			await git(workspace, 'config', 'commit.gpgsign', 'false');
			await git(workspace, 'add', '.');
			await git(workspace, 'commit', '-m', 'Baseline');
			// Let the test subscribe to TreeViews before workspaceContains activates the extension.
			await fs.unlink(path.join(main, 'Configuration.xml'));
		}
		const launchOptions = { vscodeExecutablePath: path.resolve(executable), extensionDevelopmentPath: harness, extensionTestsPath: __filename,
			launchArgs: [workspace, '--extensions-dir=' + extensions, '--user-data-dir=' + profile],
			extensionTestsEnv: { SMOKE_EXTENSIONS: extensions, SMOKE_WORKSPACE: workspace,
				...(mode === 'problems' && { SMOKE_PROBLEMS: '1' }),
				...(mode === 'scope' && { SMOKE_SOURCE_SCOPE: '1' }),
				...(mode === 'changes' && { SMOKE_CHECK_CHANGES: '1' }) } };
		if (!['scope', 'changes'].includes(mode)) { await runTests(launchOptions); }
		await runTests(launchOptions);
		if (mode === 'changes') {
			await fs.unlink(path.join(main, 'Configuration.xml'));
			await runTests({ ...launchOptions, extensionTestsEnv: { ...launchOptions.extensionTestsEnv, SMOKE_REOPEN: '1' } });
		}
	} finally { await fs.rm(temp, { recursive: true, force: true, maxRetries: 8 }); }
}
if (require.main === module) { launch().catch(error => { console.error(error); process.exitCode = 1; }); }
