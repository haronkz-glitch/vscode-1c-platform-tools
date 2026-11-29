const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const extensionId = 'yellow-hammer.1c-platform-tools';

// Invoked by VS Code's Extension Host. Its only test dependency is the public VS Code API.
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
	const expected = new Set(['block-blank-lines', 'common-module-type']);
	let codes;
	let modules;
	const deadline = Date.now() + 60_000;
	do {
		const diagnostics = vscode.languages.getDiagnostics();
		codes = new Set(diagnostics.flatMap(([, items]) =>
			items.filter(item => item.source === '1C Code Style').map(item => item.code)));
		modules = new Set(diagnostics.filter(([, items]) => items.some(item =>
			item.source === '1C Code Style' && item.code === 'block-blank-lines')).map(([uri]) => path.basename(uri.fsPath).toLowerCase()));
		if ([...expected].every(code => codes.has(code)) && ['module.bsl', 'fallback.bsl'].every(file => modules.has(file))) {
			console.log('Installed VSIX Problems:', [...codes]);
			return;
		}
		await delay(100);
	} while (Date.now() < deadline);
	assert.fail('Missing diagnostics. Observed ' + JSON.stringify({ codes: [...codes], modules: [...modules] }));
};

async function launch() {
	const { runTests } = require('@vscode/test-electron');
	const [executable, installedDir] = process.argv.slice(2);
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
		await write(path.join(workspace, 'Configuration.xml'), header +
			'<Configuration uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60001"><Properties><Name>RulesDemo</Name>' +
			'<UsePurposes><v8:Value xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
			'xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xsi:type="app:ApplicationUsePurpose">' +
			'MobilePlatformApplication</v8:Value></UsePurposes>' +
			'<ScriptVariant>English</ScriptVariant></Properties><ChildObjects><CommonModule>General</CommonModule></ChildObjects></Configuration></MetaDataObject>');
		await write(path.join(workspace, 'CommonModules/General.xml'), header +
			'<CommonModule uuid="7c5f77d0-2b6b-449d-b2a0-ba387db60002"><Properties><Name>General</Name>' +
			'<Server>true</Server><ClientOrdinaryApplication>true</ClientOrdinaryApplication><ServerCall>true</ServerCall>' +
			'<ReturnValuesReuse>DontUse</ReturnValuesReuse></Properties></CommonModule></MetaDataObject>');
		const moduleText = ['Процедура Пример()', ...Array(4).fill('    Действие();'), 'КонецПроцедуры', ''].join('\n');
		await write(path.join(workspace, 'CommonModules/General/Ext/Module.bsl'), '\uFEFF' + moduleText);
		await write(path.join(workspace, 'CommonModules/General/Ext/Fallback.bsl'), moduleText);
		const launchOptions = { vscodeExecutablePath: path.resolve(executable), extensionDevelopmentPath: harness, extensionTestsPath: __filename,
			launchArgs: [workspace, '--extensions-dir=' + extensions, '--user-data-dir=' + profile],
			extensionTestsEnv: { SMOKE_EXTENSIONS: extensions } };
		await runTests(launchOptions);
		await runTests(launchOptions);
	} finally { await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 }); }
}
if (require.main === module) { launch().catch(error => { console.error(error); process.exitCode = 1; }); }
