import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { formAt, isFormContentPath } from '../../features/codeStyle/sources/forms/formPaths';
import { ChangedTargets } from '../../features/codeStyle/core/checkScope';
import { scanFileKind } from '../../features/codeStyle/core/scanSelection';
import { sourceRoots, fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { environment, token } from './helpers';
import type { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import type { MetadataReads } from '../../features/codeStyle/sources/metadata/metadataReads';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';

suite('Code Style #97: формы, инвентарь и Git', () => {
	for (const format of ['designer', 'edt'] as const) {
		test(format + ': общая и вложенная формы; Module-only, XML-only, удаление и границы', async () => {
			const e = await environment();
			try {
				const project: ProjectRef = { ...e.project, layout: { ...e.project.layout,
					configuration: { ...e.project.layout.configuration!, format } } };
				const source = sourceRoots(project)[0], edt = format === 'edt';
				const write = async (file: string) => {
					await fs.mkdir(path.dirname(file), { recursive: true });
					await fs.writeFile(file, '');
					return file;
				};
				await write(source.entry);
				const content = await write(path.join(source.root, 'Documents', 'Order', 'Forms', 'Main', edt ? 'Form.form' : 'Ext/Form.xml'));
				const common = await write(path.join(source.root, 'CommonForms', 'Alone', edt ? 'Form.form' : 'Ext/Form.xml'));
				const module = await write(path.join(path.dirname(content), edt ? 'Module.bsl' : 'Form/Module.bsl'));
				const base = await write(path.join(path.dirname(content), 'BaseForm', edt ? 'Form.form' : 'Ext/Form.xml'));
				const stray = await write(path.join(source.root, 'Other', 'Forms', 'NotOne', edt ? 'Form.form' : 'Ext/Form.xml'));
				const provider = new FormSourceProvider({ readCommonModuleFlags() {}, schemaVersion: () => edt ? undefined : 'V2_20' } as unknown as MetadataSourceProvider, {} as MetadataReads);
				const full = await provider.enumerate(project, {}, token);
				assert.equal(full.complete, true, JSON.stringify(full.errors));
				assert.deepEqual(new Set(full.targets.map(t => t.uri)), new Set([fileUri(content), fileUri(common)]));
				const target = full.targets.find(t => t.uri === fileUri(content))!;
				assert.equal(target.form?.ownerFullName, 'Document.Order');
				assert.equal(target.form?.moduleUri, fileUri(module));
				assert.equal(target.sourceKind, 'form');
				assert.equal(formAt(source, base), undefined);
				assert.equal(isFormContentPath(stray), false);
				assert.equal(scanFileKind(content), 'form');
				assert.equal(scanFileKind(module), 'bsl');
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
				await fs.rm(path.join(source.root, 'Documents', 'Order', 'Forms', 'Main'), { recursive: true });
				const remaining = await provider.enumerate(project, { files: [fileUri(content), fileUri(common)] }, token);
				assert.deepEqual(remaining.errors, []);
				assert.equal(remaining.complete, true);
				assert.deepEqual(remaining.targets.map(item => item.uri), [fileUri(common)]);
				await fs.unlink(source.entry);
				const missingConfig = await provider.enumerate(project, { files: [fileUri(common)] }, token);
				assert.deepEqual(missingConfig.targets, []);
				assert.equal(missingConfig.complete, false);
				assert.deepEqual(missingConfig.errors.map(error => error.code), ['formEnumerate']);
				assert.match(missingConfig.errors[0].message, /ENOENT/);
			} finally { await e.cleanup(); }
		});
	}
});
