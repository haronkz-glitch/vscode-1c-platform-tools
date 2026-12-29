import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import { sourcePlatform } from '../../features/codeStyle/core/sourcePlatform';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { formAt, isFormContentPath } from '../../features/codeStyle/sources/forms/formPaths';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { scanFileKind } from '../../features/codeStyle/core/scanSelection';
import { sourceRoots, filePath, fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { environment, token } from './helpers';
import type { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import type { MetadataReads } from '../../features/codeStyle/sources/metadata/metadataReads';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';

suite('Code Style #97: формы, инвентарь и Git', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': общая и вложенная формы; Module-only, XML-only, удаление и границы', async () => {
			const e = await environment();
			const excluded = new Set<string>();
			const directories = mock.method(sourcePlatform, 'directories', () => excluded);
			try {
				const edt = format === 'edt';
				const documents = path.join(e.dir, edt ? 'src' : '', 'Documents');
				const project: ProjectRef = { ...e.project, layout: { ...e.project.layout,
					processors: [{ dir: path.join(documents, 'Nested'), format: 'designer', kind: 'processor', name: 'Nested', file: 'Nested' }],
					configuration: { ...e.project.layout.configuration!, format } } };
				const [source, processor] = sourceRoots(project);
				const write = async (file: string) => {
					await fs.mkdir(path.dirname(file), { recursive: true });
					await fs.writeFile(file, '');
					return file;
				};
				await write(source.entry);
				const leaf = edt ? 'Form.form' : 'Ext/Form.xml';
				const modulePath = edt ? 'Module.bsl' : 'Form/Module.bsl';
				const forms = path.join(documents, 'Order', 'Forms');
				const content = await write(path.join(forms, 'BaseForm', leaf));
				await write(path.join(path.dirname(content), edt ? 'Form.xml' : 'Form.form'));
				await write(path.join(forms, path.basename(leaf)));
				const nested = await write(path.join(documents, 'Nested', 'Forms', 'BaseForm', leaf));
				const blocked = await write(path.join(documents, 'Blocked', 'Forms', 'BaseForm', leaf));
				const relative = path.relative(project.root, blocked).split(path.sep).join('/');
				excluded.add(process.platform === 'win32' ? relative.toLowerCase() : relative);
				const common = await write(path.join(source.root, 'CommonForms', 'Alone', leaf));
				const module = await write(path.join(path.dirname(content), modulePath));
				const base = await write(path.join(path.dirname(content), 'BaseForm', leaf));
				const stray = await write(path.join(source.root, 'Other', 'Forms', 'NotOne', leaf));
				const provider = new FormSourceProvider({ readCommonModuleFlags() {}, schemaVersion: () => edt ? undefined : 'V2_20' } as unknown as MetadataSourceProvider, {} as MetadataReads);
				const sourceKeys = [source.key];
				const full = await provider.enumerate(project, { sourceKeys }, token);
				assert.equal(full.complete, true, JSON.stringify(full.errors));
				assert.deepEqual(full.errors, []);
				assert.deepEqual(full.targets.map(t => [t.uri, t.sourceKey, t.form?.ownerFullName, t.form?.moduleUri]), [
					[fileUri(common), source.key, undefined, fileUri(path.join(path.dirname(common), modulePath))],
					[fileUri(content), source.key, 'Document.Order', fileUri(module)],
				]);
				const target = full.targets[1];
				assert.equal(target.sourceKind, 'form');
				assert.equal(formAt(source, base), undefined);
				assert.equal(isFormContentPath(stray), false);
				assert.equal(scanFileKind(content), 'form');
				assert.equal(scanFileKind(module), 'bsl');
				const denied = await provider.enumerate(project, { sourceKeys, files: [fileUri(nested), fileUri(blocked), fileUri(module)],
					targetKeys: [targetKeyOf(processor, 'form', content)] }, token);
				assert.equal(denied.complete, true);
				assert.deepEqual(denied.targets, []);
				assert.deepEqual(denied.errors, []);
				assert.deepEqual(denied.unsupportedSourceKeys, []);
				const one = await provider.enumerate(project, { targetKeys: [targetKeyOf(source, 'form', content)] }, token);
				assert.deepEqual(one.targets.map(t => t.targetKey), [target.targetKey]);
				const changes = (...items: readonly [string, boolean][]) => new ChangedTargets(project, items.map(([path, exists]) => ({ path, exists })));
				for (const selected of [changes([module, true]), changes([module, false]), changes([content, true]), changes([module, true], [content, true])]) {
					assert.equal(selected.allows(target), true);
					assert.deepEqual(selected.formFiles([source.key]), [fileUri(content)]);
					assert.deepEqual(ChangedTargets.fromFacts(selected.exportFacts()).formFiles([source.key]), [fileUri(content)]);
				}
				assert.equal(changes([content, false], [module, true]).allows(target), false);
				assert.equal(changes([module, false], [content, false]).allows(target), false);
				assert.deepEqual(changes([module, false]).bslFiles([source.key]), []);
				assert.deepEqual(changes([content, true]).bslFiles([source.key]), []);
				assert.equal(changes([common, true]).allows(target), false);
				const contentOnly = await provider.read({ ...project, excludedRoots: [module] }, target, token);
				assert.equal(contentOnly.uri, target.uri);
				assert.equal(contentOnly.version, target.sourceVersion);
				await fs.rm(path.join(forms, 'BaseForm'), { recursive: true });
				const remaining = await provider.enumerate(project, { files: [fileUri(content), fileUri(common)] }, token);
				assert.deepEqual(remaining.errors, []);
				assert.equal(remaining.complete, true);
				assert.deepEqual(remaining.targets.map(item => item.uri), [fileUri(common)]);
				await fs.unlink(source.entry);
				const commonUri = fileUri(common);
				for (const [selection, expectedPath] of [[{ files: [commonUri] }, filePath(commonUri, true)], [{ sourceKeys }, source.entry]] as const) {
					const missingConfig = await provider.enumerate(project, selection, token);
					assert.deepEqual(missingConfig.targets, []);
					assert.equal(missingConfig.complete, false);
					assert.deepEqual(missingConfig.errors.map(error => [error.code, error.sourceKey, error.path]),
						[['formEnumerate', source.key, expectedPath]]);
					assert.match(missingConfig.errors[0].message, /ENOENT/);
				}
			} finally { directories.mock.restore(); await e.cleanup(); }
		});
	}
});
