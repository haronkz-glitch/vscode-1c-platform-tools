import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { commonModuleTypeRule } from '../../features/codeStyle/rules/metadata/common-module-type.check';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { sourceEntry } from '../../shared/projectLayout';
import { sameProjectRoot } from '../../shared/workspaceProjects';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { issuedTicket, effective, token } from './helpers';
import { checkScopedMetadata } from './task16Formats';

const designerHeader = '<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21">';
const edtNamespace = 'xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"';
const configurationUuid = '7c5f77d0-2b6b-449d-b2a0-ba387db60001';
const moduleUuid = '7c5f77d0-2b6b-449d-b2a0-ba387db60002';

function configurationText(format: 'designer' | 'edt', mobile: boolean, extension = false): string {
	return format === 'designer' ? `
${designerHeader}
	<Configuration uuid="${configurationUuid}">
		<Properties>${extension ? '\n\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>' : ''}
			<Name>RulesDemo</Name>
			<UsePurposes>
				<v8:Value xmlns:v8="http://v8.1c.ru/8.1/data/core"
					xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
					xmlns:app="http://v8.1c.ru/8.2/managed-application/core"
					xsi:type="app:ApplicationUsePurpose">${mobile ? 'MobilePlatformApplication' : 'PlatformApplication'}</v8:Value>
			</UsePurposes>
			<ScriptVariant>English</ScriptVariant>
		</Properties>
		<ChildObjects><CommonModule>General</CommonModule>${extension ? '<CommonModule>Borrowed</CommonModule>' : ''}</ChildObjects>
	</Configuration>
</MetaDataObject>`.trimStart() : `
<mdclass:Configuration ${edtNamespace} uuid="${configurationUuid}">
	<name>RulesDemo</name>${extension ? '\n\t<objectBelonging>Adopted</objectBelonging><extension><defaultLanguage>Checked</defaultLanguage></extension>' : ''}
	<usePurposes>${mobile ? 'MobileDevice' : 'PersonalComputer'}</usePurposes>
	<scriptVariant>English</scriptVariant>
	<commonModules>CommonModule.General</commonModules>${extension ? '\n\t<commonModules>CommonModule.Borrowed</commonModules>' : ''}
</mdclass:Configuration>`.trimStart();
}

function moduleText(format: 'designer' | 'edt', serverCall: boolean, adopted = false): string {
	return format === 'designer' ? `
${designerHeader}
	<CommonModule uuid="${moduleUuid}">
		<Properties>
			<Name>${adopted ? 'Borrowed' : 'General'}</Name>${adopted ? '\n\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>' : ''}
			<Server>true</Server>
			<ClientOrdinaryApplication>true</ClientOrdinaryApplication>
			<ServerCall>${serverCall}</ServerCall>
			<ReturnValuesReuse>DontUse</ReturnValuesReuse>
		</Properties>
	</CommonModule>
</MetaDataObject>`.trimStart() : `
<mdclass:CommonModule ${edtNamespace} uuid="${moduleUuid}">
	<name>${adopted ? 'Borrowed' : 'General'}</name>${adopted ? '\n\t<objectBelonging>Adopted</objectBelonging>' : ''}
	<server>true</server>
	<clientOrdinaryApplication>true</clientOrdinaryApplication>
	<serverCall>${serverCall}</serverCall>
</mdclass:CommonModule>`.trimStart();
}

suite('Code Style: common-module-type с md-sparrow', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(`Публикует и снимает замечание в формате ${format}, учитывает изменение корня`, async function () {
			const jarPath = process.env.MD_SPARROW_JAR;
			if (!jarPath) { this.skip(); }
			this.timeout(60_000);

			const root = await createTestWorkspace({ template: 'empty-project' });
			const store = new IssueStore();
			const publisher = new CodeStyleProblemsPublisher(store);
			const workspace = vscode.workspace as { getConfiguration: typeof vscode.workspace.getConfiguration };
			const previousGetConfiguration = workspace.getConfiguration;
			workspace.getConfiguration = (section, scope) => {
				const config = previousGetConfiguration(section, scope);
				if (section !== '1c-platform-tools' || !(scope instanceof vscode.Uri) || !sameProjectRoot(scope.fsPath, root)) { return config; }
				const paths: Record<string, string> = {
					'components.path.metadataJar': jarPath,
					'components.path.java': process.env.MD_SPARROW_JAVA ?? 'java',
				};
				return { ...config, get: (key: string, fallback?: unknown) => paths[key] ?? config.get(key, fallback) } as vscode.WorkspaceConfiguration;
			};
			try {
				const configuration = { dir: path.join(root, 'configuration'), format, name: 'RulesDemo', isExtension: false };
				const extension = { dir: path.join(root, 'configuration.extension'), format, name: 'RulesDemoExt', isExtension: true };
				const project: ProjectRef = { key: projectKeyOf(root), root, candidate: true, excludedRoots: [], layout: {
					configuration, others: [], extensions: [extension], testExtensions: [], processors: [], reports: [],
					testProcessors: [], externals: [], subProjects: [],
				} };
				const configFile = sourceEntry(configuration);
				const moduleFile = (sourceDir: string, name = 'General') => path.join(sourceDir, format === 'designer'
					? `CommonModules/${name}.xml` : `src/CommonModules/${name}/${name}.mdo`);
				const objectFile = moduleFile(configuration.dir);
				const extensionFile = moduleFile(extension.dir);
				const adoptedFile = moduleFile(extension.dir, 'Borrowed');
				await fs.mkdir(path.dirname(configFile), { recursive: true });
				await fs.mkdir(path.dirname(objectFile), { recursive: true });
				await fs.writeFile(configFile, configurationText(format, true));
				await fs.writeFile(objectFile, moduleText(format, true));
				await fs.mkdir(path.dirname(sourceEntry(extension)), { recursive: true });
				await fs.mkdir(path.dirname(extensionFile), { recursive: true });
				await fs.mkdir(path.dirname(adoptedFile), { recursive: true });
				await fs.writeFile(sourceEntry(extension), configurationText(format, false, true));
				await fs.writeFile(extensionFile, moduleText(format, false));
				await fs.writeFile(adoptedFile, moduleText(format, true, true));

				const provider = new MetadataSourceProvider(createMockExtensionContext(root, root));
				const engine = new CodeStyleEngine();
				const settings = { ...effective, severity: 'error' as const };
				store.setRuleRevisions(project.key, { [commonModuleTypeRule.id]: settings.revision });
				let sequence = 0;
				const run = async (file = objectFile) => {
					const uri = vscode.Uri.file(file).toString();
					const inventory = await provider.enumerate(project, {}, token);
					assert.ok(inventory.complete, JSON.stringify(inventory.errors));
					const target = inventory.targets.find((candidate) => candidate.objectType === 'CommonModule' && candidate.uri === uri);
					assert.ok(target, JSON.stringify(inventory));
					const result = await engine.checkTarget(project, target, provider, [commonModuleTypeRule],
						{ [commonModuleTypeRule.id]: settings }, token, (uri) => store.fileGeneration(uri));
					const [pair] = result.pairs;
					if (file === adoptedFile) { return pair; }
					assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
					assert.ok(await store.commit(issuedTicket(store, {
						runId: 'run-' + ++sequence, sequence, project, projectKey: project.key, ruleId: commonModuleTypeRule.id,
						ruleDefinitionRevision: 1, area: 'metadata', category: 'metadata', severity: settings.severity, target,
						settingsRevision: settings.revision, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies,
						cancellation: token,
					}), pair.issues, pair.checkedPropertyKeys));
					return pair;
				};
				const diagnostics = vscode.languages.createDiagnosticCollection('unrelated');
				try {
					const uri = vscode.Uri.file(objectFile);
					diagnostics.set(uri, [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'Сторонняя диагностика')]);
					const problem = () => vscode.languages.getDiagnostics(uri).find((entry) => entry.code === commonModuleTypeRule.id);
					const invalid = await run();
					assert.equal(invalid.issues.length, 1);
					assert.equal(invalid.issues[0].profileId, 'SERVER');
					assert.deepEqual(store.getIssues()[0].propertyDifferences?.map(({ propertyKey, actual, expected }) => (
						{ propertyKey, actual, expected }
					)), [{ propertyKey: 'commonModule.serverCall', actual: true, expected: false }]);
					assert.equal(store.getPairStates({ uri: invalid.target.uri })[0].checkedPropertyKeys?.length, 6);
					assert.equal(problem()?.source, '1C Code Style');
					assert.equal(problem()?.severity, vscode.DiagnosticSeverity.Error);
					assert.equal(problem()?.range.start.line, 0);
					assert.equal(await fs.readFile(objectFile, 'utf8'), moduleText(format, true));

					const native = await run(extensionFile);
					assert.equal(native.target.name, invalid.target.name);
					assert.notEqual(native.target.sourceKey, invalid.target.sourceKey);
					assert.notEqual(native.issues[0].id, invalid.issues[0].id);
					assert.deepEqual(native.issues[0].propertyDifferences?.map(({ propertyKey }) => propertyKey), ['commonModule.externalConnection']);
					assert.equal(native.checkedPropertyKeys?.length, 8);
					const adopted = await run(adoptedFile);
					assert.equal(adopted.status, 'skipped');
					assert.equal(adopted.checkedPropertyKeys, undefined);
					assert.deepEqual(adopted.issues, []);

					await fs.writeFile(objectFile, moduleText(format, false));
					const valid = await run();
					assert.deepEqual(valid.issues, []);
					assert.equal(problem(), undefined);
					assert.equal(vscode.languages.getDiagnostics(uri).length, 1);
					assert.equal(store.getPairStates({ uri: valid.target.uri })[0].checkedPropertyKeys?.length, 6);

					await fs.writeFile(configFile, configurationText(format, false));
					const desktop = await run();
					assert.equal(desktop.issues.length, 1);
					assert.equal(desktop.issues[0].id, invalid.issues[0].id);
					assert.deepEqual(desktop.issues[0].propertyDifferences?.map(({ propertyKey }) => propertyKey), ['commonModule.externalConnection']);
					assert.equal(store.getPairStates({ uri: desktop.target.uri })[0].checkedPropertyKeys?.length, 8);
					assert.ok(problem());
					store.invalidateUri(vscode.Uri.file(configFile).toString());
					assert.equal(problem(), undefined);
					assert.equal(store.getPairStates({ uri: desktop.target.uri })[0].stale, true);
					assert.equal(store.getIssues({ status: 'current', uri: native.target.uri }).length, 1);
					await checkScopedMetadata(project, createMockExtensionContext(root, root));
				} finally {
					diagnostics.dispose();
				}
			} finally {
				workspace.getConfiguration = previousGetConfiguration;
				publisher.dispose();
				store.dispose();
				await stopMdSparrowResidents();
				await cleanupTestWorkspace(root);
			}
		});
	}
});
