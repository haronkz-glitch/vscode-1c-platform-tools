import { callbackEngine } from './callbackEngine';
import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { canonicalFileUri, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { GitStatusProvider } from '../../features/codeStyle/git/gitStatus';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import type { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { sameProjectRoot } from '../../shared/workspaceProjects';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, environment, finishCleanups, token, type Environment } from './helpers';

export function rightsXml(flag: boolean, objects: Record<string, Record<string, boolean>> = {}) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<Rights xmlns="http://v8.1c.ru/8.2/roles" version="2.21">
	<setForNewObjects>${flag}</setForNewObjects>
	<setForAttributesByDefault>true</setForAttributesByDefault>
	<independentRightsOfChildObjects>true</independentRightsOfChildObjects>
${Object.entries(objects).map(([object, grants]) => `	<object>
		<name>${object}</name>
${Object.entries(grants).map(([right, value]) => `		<right>
			<name>${right}</name>
			<value>${value}</value>${right === 'InteractiveDelete' ? `
			<restrictionByCondition>
				<condition>Test</condition>
			</restrictionByCondition>` : ''}
		</right>
`).join('')}	</object>
`).join('')}</Rights>`;
}

export function rights(flag: boolean, value?: boolean, grants: Record<string, boolean> = {}) {
	return rightsXml(flag, {
		'Catalog.Goods': { ...(value === undefined ? {} : { InteractiveDelete: value }), Delete: true, ...grants },
		'Catalog.Goods.Attribute.Code': { View: true },
	});
}

export function metadataWriter(write: Environment['write'], format: 'designer' | 'edt') {
	return async (kind: string, name: string, n: number, children = '', properties = '') => {
		const uuid = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
		const group = kind === 'Configuration' ? '' : kind + 's/';
		return format === 'designer' ? write(group + name + '.xml',
			'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" ' +
			'xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema" ' +
			`xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.21"><${kind} uuid="${uuid}"><Properties>` +
			`<Name>${kind === 'Configuration' ? 'Test' : name}</Name>${properties}</Properties><ChildObjects>${children}</ChildObjects></${kind}></MetaDataObject>`)
			: write(`src/${group}${name}/${name}.mdo`,
				`<mdclass:${kind} xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${uuid}">` +
				`<name>${kind === 'Configuration' ? 'Test' : name}</name>${properties}${children}</mdclass:${kind}>`);
	};
}

export async function roleFixture(e: Environment, format: 'designer' | 'edt', additional: string[][] = []) {
	const designer = format === 'designer';
	e.project.layout.configuration = { dir: e.dir, name: 'Test', format, isExtension: false };
	const object = metadataWriter(e.write, format);
	if (!designer) { await fs.unlink(path.join(e.dir, 'Configuration.xml')); }
	const configure = (extra = false, role = true) => object('Configuration', 'Configuration', 1,
		[['Catalog', 'Goods'], ['Role', 'Other'], ...(role ? [['Role', 'Test']] : []), ...(extra ? [['Catalog', 'Extra']] : []), ...additional]
			.map(([kind, name]) => {
				const group = kind[0].toLowerCase() + kind.slice(1) + 's';
				return designer ? `<${kind}>${name}</${kind}>` : `<${group}>${kind}.${name}</${group}>`;
			}).join(''));
	await configure();
	await object('Catalog', 'Goods', 2);
	await object('Role', 'Other', 3);
	await e.write(designer ? 'Roles/Other/Ext/Rights.xml' : 'src/Roles/Other/Rights.rights', rightsXml(false));
	const role = await object('Role', 'Test', 4);
	const file = await e.write(designer ? 'Roles/Test/Ext/Rights.xml' : 'src/Roles/Test/Rights.rights', rights(false, true));
	return { role, file, configure, object };
}

async function checkExtension(e: Environment, provider: MetadataSourceProvider, script: RuleDefinition) {
	const dir = path.join(e.root, 'extension');
	const project = { ...e.project, layout: { ...e.project.layout, extensions: [{ dir, name: 'Ext', format: 'designer' as const, isExtension: true }] } };
	const write = async (relative: string, text: string) => {
		const file = path.join(dir, relative);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, text);
		return canonicalFileUri(fileUri(file));
	};
	const object = (kind: string, name: string, n: number, adopted: boolean, properties = '', children = '') =>
		`<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" version="2.21">` +
		`<${kind} uuid="00000000-0000-4000-8000-00000000000${n}"><Properties><Name>${name}</Name>` +
		(adopted ? '<ObjectBelonging>Adopted</ObjectBelonging>' : '') +
		`${properties}</Properties><ChildObjects>${children}</ChildObjects></${kind}></MetaDataObject>`;
	await write('Configuration.xml', object('Configuration', 'Ext', 6, true,
		'<DefaultRoles><xr:Item>Role.Native</xr:Item></DefaultRoles>', '<Role>Native</Role><Role>Test</Role><Catalog>Goods</Catalog>'));
	const goods = await write('Catalogs/Goods.xml', object('Catalog', 'Goods', 7, true));
	await write('Roles/Test.xml', object('Role', 'Test', 8, true));
	await write('Roles/Native.xml', object('Role', 'Native', 9, false));
	await write('Roles/Test/Ext/Rights.xml', rights(true, false));
	const native = 'Roles/Native/Ext/Rights.xml';
	const rightsUri = await write(native, rights(true));
	const inventory = await provider.enumerate(project, {}, token);
	assert.ok(inventory.complete, JSON.stringify(inventory.errors));
	const engine = callbackEngine();
	for (const extension of [false, true]) {
		const target = inventory.targets.find(item => item.isSourceRoot && (item.sourceRoot === dir) === extension);
		assert.ok(target);
		const probe: RuleDefinition = { ...script, supportsTarget: undefined, supportsMetadataObjectType: undefined,
			requires: ['metadata.list', 'metadata.roleRights'], check: async ({ metadata }) => {
				const roles = await metadata.list('Role');
				assert.ok(roles.status === 'ready' && roles.complete);
				assert.deepEqual(roles.objects.map(item => item.name), extension ? ['Native', 'Test'] : ['Other', 'Test']);
				const test = roles.objects.find(item => item.name === 'Test')!;
				const foreign = inventory.targets.find(item => item.name === 'Test' && item.sourceKey !== target.sourceKey);
				assert.ok(foreign);
				assert.equal((await metadata.roleRights(foreign)).status, 'skipped');
				for (const ref of [test, 'Role.Test']) {
					const result = await metadata.roleRights(ref);
					assert.ok(result.status === 'ready');
					assert.equal(result.rightsUri.includes('/extension/'), extension);
					const rows = [...result.effectiveRights('InteractiveDelete')];
					assert.equal(rows.find(row => row.fullName === 'Catalog.Goods')?.value, !extension);
					if (extension) {
						const implicit = [...result.effectiveRights('Read')].find(row => row.fullName === 'Catalog.Goods');
						assert.equal(implicit?.value, 'unknown');
					}
				}
				return [];
			} };
		const { pairs: [pair] } = await engine.checkTarget(project, target, provider, [probe], { [probe.id]: effective }, token, () => 0);
		assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
	}
	const settings = { ...effective, options: { excludeRoleNamePattern: '', excludeObjectNamePattern: '' } };
	const run = async (name: string, extension: boolean) => {
		const target = inventory.targets.find(item => item.name === name && item.objectType === 'Role' && (item.sourceRoot === dir) === extension);
		assert.ok(target, JSON.stringify(inventory.targets));
		const { pairs: [pair] } = await engine.checkTarget(project, target, provider, [script], { [script.id]: settings }, token, () => 0);
		assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
		return pair;
	};
	assert.equal((await run('Test', false)).issues.length, 2);
	const adopted = await run('Test', true);
	assert.equal(adopted.issues.length, 0);
	assert.deepEqual(adopted.unchecked?.map(reason => reason.code), ['role-rights-source-unverified']);
	const own = await run('Native', true);
	assert.equal(own.issues.length, 0);
	assert.deepEqual(own.unverifiedPropertyKeys ?? [], []);
	assert.deepEqual(own.unchecked ?? [], []);
	const base = canonicalFileUri(fileUri(path.join(e.dir, 'Configuration.xml')));
	const configuration = canonicalFileUri(fileUri(path.join(dir, 'Configuration.xml')));
	for (const uri of [base, goods, configuration, rightsUri]) { assert.ok(own.dependencies.some(dep => dep.uri === uri), uri); }
	await write(native, rights(true, true));
	await provider.enumerate(project, {}, token);
	const explicit = await run('Native', true);
	assert.equal(explicit.issues.length, 1);
	assert.equal(canonicalFileUri(explicit.issues[0].location.uri), rightsUri);
	await write(native, rightsXml(false, { 'Catalog.Extra': { InteractiveDelete: true } }));
	await provider.enumerate(project, {}, token);
	const baseOnly = await run('Native', true);
	assert.equal(baseOnly.issues.length, 1);
	assert.match(baseOnly.issues[0].message, /Справочник\.Extra.*\(явно\)/u);
}

export function roleGit({ root, project, store }: Environment) {
	const status = new GitStatusProvider();
	const git = (...args: string[]) => promisify(execFile)('git', ['-C', root, ...args], { windowsHide: true });
	const commit = async () => {
		await git('add', '.');
		await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Test');
	};
	const changes = async () => {
		const result = await status.status({ root, key: project.key });
		assert.equal(result.state, 'available');
		store.applyCheckScope(project.key, { mode: 'changes', changed: new ChangedTargets(project, result.snapshot.paths.values()) });
	};
	return { status, git, commit, changes };
}

export async function checkRoleRightsFormat(e: Environment, format: 'designer' | 'edt', jar: string,
	rules: RuleRegistry, sources: SourceRegistry, planner: ScanPlanner) {
	const { root, project, store } = e;
	const { role, file, configure, object } = await roleFixture(e, format);
	const uri = canonicalFileUri(fileUri(file));
	const targetKey = targetKeyOf(sourceRoots(project)[0], 'metadata', role);
	const scripts = ['right-interactive-delete', 'right-delete', 'right-predefined-data-deletion']
		.map(id => createRequire(__filename)(fixturePath('..', '..', '..', 'user-rules', id + '.js')) as RuleDefinition);
	const [script, deletion, predefined] = scripts;
	rules.addUserRules(scripts);
	const provider = new MetadataSourceProvider(createMockExtensionContext(root, root), key => store.inventoryRevision(key));
	sources.register(provider);
	const reads = mock.method(provider, 'readRoleRights');
	const config = metadataRuntime(root, jar);
	let sequence = 0;
	const scan = async (partial = true, ruleIds = [script.id]) => planner.scan({ projectRoot: root, ruleIds,
		...partial ? { mode: 'partial', files: [uri] } : { mode: 'full' } }, 'rights-' + ++sequence, sequence, token);
	const check = async (count: number, partial = true, missing = false) => {
		const result = await scan(partial);
		assert.deepEqual(result.errors, [], JSON.stringify(result));
		assert.equal(result.complete, !missing, JSON.stringify(result));
		assert.deepEqual(result.pairs.flatMap(pair => pair.unchecked?.map(reason => reason.code) ?? []),
			missing ? ['role-rights-unavailable'] : []);
		if (partial) { assert.deepEqual(result.actualTargets, [targetKey]); }
		const issues = store.getIssues({ ruleId: script.id });
		assert.equal(issues.length, count, JSON.stringify(result));
		assert.ok(issues.every(issue => issue.targetKey === targetKey && canonicalFileUri(issue.location.uri) === uri));
		return issues;
	};
	const { status, git, commit, changes } = roleGit(e);
	try {
		const enumerate = provider.sourceInventory.bind(provider);
		const interrupted = mock.method(provider, 'sourceInventory', async (...args: Parameters<typeof enumerate>) => {
			const inventory = await enumerate(...args);
			store.bumpInventory(project.key);
			return inventory;
		});
		try {
			const stale = await scan();
			assert.ok(!stale.complete && !stale.issues, JSON.stringify(stale));
			assert.deepEqual(store.getIssues(), []);
		} finally {
			interrupted.mock.restore();
			reads.mock.resetCalls();
		}
		const [first] = await check(1);
		assert.match(first.message, /Справочник\.Goods.*\(явно\)/u);
		assert.equal(reads.mock.callCount(), 1);
		const dto = await reads.mock.calls[0].result;
		assert.ok(dto?.status === 'ready');
		assert.ok(dto.complete && !dto.incomplete);
		assert.deepEqual([dto.setForAttributesByDefault, dto.independentRightsOfChildObjects, dto.setForNewObjects], [true, true, false]);
		assert.ok(dto.records.some(record => record.name === 'InteractiveDelete' && record.restricted));
		assert.ok(dto.records.some(record => record.fullName === 'Catalog.Goods.Attribute.Code'));
		assert.ok(dto.rightsByKind.Catalog.includes('InteractiveDelete'));
		assert.deepEqual(await check(1, false), [first]);
		const together = async (partial: boolean) => {
			const before = reads.mock.callCount();
			const result = await scan(partial, scripts.map(rule => rule.id));
			assert.ok(result.complete && !result.errors.length, JSON.stringify(result));
			if (partial) {
				assert.deepEqual(result.actualTargets, [targetKey]);
				assert.equal(reads.mock.callCount() - before, 1);
			}
			return store.getIssues().filter(issue => issue.targetKey === targetKey);
		};
		const grants = Object.fromEntries(['Read', 'View', 'Update', 'Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked', 'InteractiveDeleteMarkedPredefinedData', 'InteractiveSetDeletionMarkPredefinedData',
			'InteractiveClearDeletionMarkPredefinedData', 'InteractiveDeletePredefinedData']
			.map(name => [name, true]));
		await fs.writeFile(file, rights(false, true, grants));
		const granted = await together(true);
		assert.deepEqual(granted.map(issue => issue.ruleId).sort(), [deletion.id, script.id, ...Array(4).fill(predefined.id)]);
		const removed = granted.find(issue => issue.ruleId === predefined.id && issue.message.includes('Интерактивное удаление предопределённых'));
		assert.ok(removed);
		await fs.writeFile(file, rights(false, true, { ...grants, InteractiveDeletePredefinedData: false }));
		const updated = await together(true);
		assert.deepEqual(updated, granted.filter(issue => issue !== removed));
		assert.deepEqual(await together(false), updated);
		await fs.writeFile(file, rights(false, true));
		const initial = await together(true);
		assert.deepEqual(initial.map(issue => issue.ruleId).sort(), [deletion.id, script.id]);
		await fs.writeFile(file, rights(false, false));
		const remaining = await together(true);
		assert.deepEqual(remaining, initial.filter(issue => issue.ruleId === deletion.id));
		assert.deepEqual(await together(false), remaining);
		await fs.writeFile(file, rights(false, true));
		await git('init', '-q');
		await commit();
		await fs.writeFile(file, rights(true));
		await changes();
		const [second] = await check(1, false);
		assert.deepEqual([second.anchor, second.id], [first.anchor, first.id]);
		assert.match(second.message, /по умолчанию/u);
		await commit();
		await changes();
		assert.deepEqual(store.getIssues(), []);
		await check(0, false);
		store.applyCheckScope(project.key, { mode: 'all' });
		await fs.writeFile(file, rights(true, false));
		await check(0);
		await fs.writeFile(file, rightsXml(false));
		await check(0);
		await fs.writeFile(file, rightsXml(true));
		assert.match((await check(1))[0].message, /по умолчанию/u);
		await fs.writeFile(file, rights(false, true).replace('<name>Delete</name>', '<name>InteractiveDelete</name>'));
		const broken = await scan();
		assert.ok(!broken.complete && broken.errors.length, JSON.stringify(broken));
		await fs.unlink(file);
		await check(0, true, true);
		await fs.writeFile(file, rights(true));
		assert.ok(store.invalidateUri(uri).some(pair => pair.targetKey === targetKey));
		await check(1);
		await object('Catalog', 'Extra', 5);
		await configure(true);
		store.bumpInventory(project.key);
		await check(2);
		await fs.unlink(file);
		await check(0, true, true);
		assert.ok(reads.mock.calls.every(call => call.arguments[1].targetKey === targetKey || call.arguments[1].name === 'Other'));
		await fs.writeFile(file, rights(true));
		await check(2);
		if (format === 'designer') { await checkExtension(e, provider, script); }
		await fs.unlink(role);
		await configure(true, false);
		store.bumpInventory(project.key);
		await check(0, false);
	} finally {
		config.mock.restore();
		status.dispose();
		await stopMdSparrowResidents();
	}
}

export function metadataRuntime(root: string, jar: string, ...otherRoots: string[]) {
	const roots = [root, ...otherRoots];
	const getConfiguration = vscode.workspace.getConfiguration;
	return mock.method(vscode.workspace, 'getConfiguration', (...[section, scope]: Parameters<typeof getConfiguration>) => {
		const settings = getConfiguration(section, scope);
		if (section !== '1c-platform-tools' || !(scope instanceof vscode.Uri) ||
			!roots.some(candidate => sameProjectRoot(scope.fsPath, candidate))) { return settings; }
		const paths: Record<string, string> = {
			'components.path.metadataJar': jar, 'components.path.java': process.env.MD_SPARROW_JAVA ?? 'java',
		};
		return { ...settings, get: (key: string, fallback?: unknown) => paths[key] ?? settings.get(key, fallback) } as vscode.WorkspaceConfiguration;
	});
}

/** One fresh real-JAR environment per registered scenario; the caller owns local probes. */
export async function withMetadataEnvironment(context: Mocha.Context, timeout: number,
	body: (e: Environment & { readonly context: vscode.ExtensionContext }, createPool: (workers: number) => WorkerPool) => Promise<void>) {
	const jar = process.env.MD_SPARROW_JAR;
	if (!jar) { context.skip(); }
	context.timeout(timeout);
	const e = await environment();
	const pools: WorkerPool[] = [];
	const errors: unknown[] = [];
	let runtime: ReturnType<typeof metadataRuntime> | undefined;
	try {
		runtime = metadataRuntime(e.root, jar);
		let extensionContext: vscode.ExtensionContext | undefined;
		await body({ ...e, get context() { return extensionContext ??= createMockExtensionContext(e.root, e.root); } }, workers => {
			const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), workers);
			pools.push(pool);
			return pool;
		});
	} catch (error) { errors.push(error); }
	await finishCleanups(errors, [() => runtime?.mock.restore(), ...pools.map(pool => () => pool.dispose()),
		stopMdSparrowResidents, e.cleanup]);
}
