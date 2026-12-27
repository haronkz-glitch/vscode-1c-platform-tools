import { selectFormParts } from '../../analysis/forms/formSelection';
import type { FormSelection, FormPartsReply } from '../../contracts/form';
import type { FileVersion } from '../../contracts/inputs';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { bslSource } from '../project/sourceOwnership';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CancellationToken } from 'vscode';
import { stableHashParts, targetCompare, targetKeyOfPathKey } from '../../core/identity';
import type { CodeStyleError, ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection } from '../../contracts/sourceProvider';
import { diskVersion, sourceInputs, stale } from '../freshness/inputs';
import { fileUri, filePath, sameFile } from '../project/sourcePaths';
import { FormsReader } from './formReads';
import { contentName, formAt, formDirectory, formEnabledRoot } from './formPaths';

export class FormSourceProvider extends FormsReader implements SourceProvider {
	readonly kind = 'form' as const;

	/** Internal BSL consumer: only its exact managed form's selected root names, no extra target execution. */
	async readBslFormContext(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: CancellationToken) {
		if (target.sourceKind !== 'bsl') { return; }
		checkCancellation(token);
		const { paths } = sourceInputs(project), file = filePath(target.uri,true), source = bslSource(project,target,paths);
		const location = file && source && formAt(source,file);
		if (!file || !source || !location || location.role !== 'module') { return; }
		const files = [location.content, location.descriptor, location.module, source.entry];
		const uris = files.map(fileUri);
		const versions = await Promise.all(uris.map(uri => fileVersion(uri,{reason:'direct'}).catch(error => {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return undefined;
		})));
		checkCancellation(token);
		if (versions.some(v => v === undefined)) { return; }
		const inventory = await this.enumerate(project, {files:[uris[0]],sourceKeys:[source.key]}, token);
		checkCancellation(token);
		const form = inventory.targets.length === 1 ? inventory.targets[0] : undefined;
		if (!inventory.complete) { throw new SourceDataError('sourceReadFailed', inventory.errors[0]?.message ?? 'Не прочитано описание формы.'); }
		if (!form?.form || form.metadata?.schemaSupported === false) { return; }
		if (form.metadata?.targetVersion !== versions[0] || form.metadata?.configurationVersion !== versions[3] ||
			!sameFile(file, filePath(form.form.moduleUri,true) ?? '')) { stale(); }
		const saved = paths.ownedUris();
		const verify = async () => {
			const current = await Promise.all(uris.map(uri => saved.saved(uri, source.key)));
			if (current.some((v,i) => v !== versions[i])) { stale(); }
		};
		const model = await this.readFormModel(project,form,token).catch(error => {
			if (!(error instanceof SourceDataError) || error.code !== 'unsupportedSource') { throw error; }
			return undefined;
		});
		if (!model) { return; }
		let compatibility: Promise<string|undefined> | undefined;
		return async (selection: FormSelection, dynamic: boolean): Promise<FormPartsReply> => {
			const [part] = selection.select;
			if (selection.select.length !== 1 || part.section !== 'callArguments' ||
				!part.filter || Object.keys(part.filter).join() !== 'names') { return {parts:[]}; }
			checkCancellation(token);
			const mode = dynamic ?
				await (compatibility ??= this.readConfiguration(project,form,token).then(c => c.compatibilityMode)) : undefined;
			await verify();
			checkCancellation(token);
			const result = selectFormParts(model, selection, () => checkCancellation(token));
			return mode === undefined ? result : {parts: result.parts.map(p => p.section==='callArguments' && p.projection ?
				{...p,projection:{...p.projection,compatibilityMode:mode}} : p)};
		};
	}

	async enumerate(project: ProjectRef, selection: SourceSelection, token: CancellationToken): Promise<SourceInventory> {
		const inputs = sourceInputs(project), { paths } = inputs;
		const targets: TargetDescriptor[] = [], errors: CodeStyleError[] = [], unsupportedSourceKeys: string[] = [];
		const versions = new Map<string, Promise<string>>(), seen = new Set<string>();
		const filter = selection.sourceKeys && new Set(selection.sourceKeys);
		const roots = paths.roots.filter(s => !filter || filter.has(s.key));
		const allows = paths.walkChildren();
		const partial = selection.files !== undefined || selection.targetKeys !== undefined;
		let trusted: ReturnType<typeof paths.trustedRoots> | undefined;
		const configurationVersion = (source: SourceRef) => {
			let pending = versions.get(source.key);
			if (!pending) {
				const ref = paths.resolve(source.entry);
				ref.admit(source.key);
				versions.set(source.key, pending = diskVersion(ref.file));
			}
			return pending;
		};
		const fail = (source: SourceRef, file: string, error: unknown) => {
			errors.push({ code: 'formEnumerate', projectKey: project.key, sourceKey: source.key, path: file, message: String(error) });
		};
		const unsupported = (source: SourceRef) => {
			if (unsupportedSourceKeys.includes(source.key)) { return; }
			unsupportedSourceKeys.push(source.key);
			errors.push({ code: 'unsupportedSource', projectKey: project.key, sourceKey: source.key,
				path: source.entry, message: 'Проверка форм внешних обработок и отчётов не поддерживается.' });
		};
		const add = async (file: string, requested?: string) => {
			const ref = paths.resolve(file), source = ref.source;
			if (!source || filter && !filter.has(source.key) || ref.excluded || token.isCancellationRequested) { return; }
			if (!formEnabledRoot(source)) { unsupported(source); return; }
			const location = formAt(source, file);
			if (location?.role !== 'content') { return; }
			const targetKey = targetKeyOfPathKey(source, this.kind, ref.key);
			if (requested && requested !== targetKey || seen.has(targetKey)) { return; }
			seen.add(targetKey);
			try {
				if (partial) {
					const trustedRoots = await (trusted ??= paths.trustedRoots());
					const parent = trustedRoots.sources.find(s => s.source.key === source.key);
					let real: string;
					try { real = await ref.ownedPath(source, trustedRoots); }
					catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; } throw error; }
					if (!parent || !sameFile(real, path.resolve(parent.real, path.relative(source.root, ref.file)))) { return; }
				}
				const [configVersion, targetVersion] = await Promise.all([configurationVersion(source), diskVersion(ref.file)]);
				const target: TargetDescriptor = { projectKey: project.key, sourceKey: source.key, sourceKind: this.kind, targetKey,
					uri: fileUri(ref.file), sourceVersion: targetVersion, sourceRoot: source.root, name: location.name, format: source.format,
					metadata: { configurationFile: source.entry, objectFile: ref.file, targetVersion, configurationVersion: configVersion },
					form: { moduleUri: fileUri(location.module), descriptorUri: fileUri(location.descriptor), own: source.kind === 'configuration',
						ownerUri: location.ownerFile && fileUri(location.ownerFile), ownerFullName: location.ownerFullName } };
				const schemaVersion = await this.metadataProvider.schemaVersion(project, source, target);
				const supported = { ...target, metadata: { ...target.metadata!, schemaVersion } };
				if (!token.isCancellationRequested && selection.allowsTarget?.(supported) !== false) {
					inputs.accept(supported, ref);
					targets.push(supported);
				}
			} catch (error) { fail(source, file, error); }
		};
		async function walk(source: SourceRef, directory: string, parts: readonly string[]): Promise<void> {
			if (token.isCancellationRequested) { return; }
			try {
				const entries = await fs.readdir(directory, { withFileTypes: true });
				for (const entry of entries) {
					if (token.isCancellationRequested) { return; }
					const file = path.join(directory, entry.name);
					if (!allows(paths.resolve(file, source).key, entry.name)) { continue; }
					if (entry.isDirectory()) {
						const next = [...parts, entry.name];
						if (formDirectory(next, source.format === 'edt')) { await walk(source, file, next); }
					} else if (entry.isFile() && contentName(entry.name)) { await add(file); }
				}
			} catch (error) { fail(source, directory, error); }
		}
		if (partial) {
			for (const uri of selection.files ?? []) {
				const file = selection.resolved?.get(uri)?.file ?? filePath(uri, true);
				if (file) { await add(file); }
			}
			for (const key of selection.targetKeys ?? []) {
				const marker = '|form|', pos = key.lastIndexOf(marker);
				if (pos >= 0) { await add(selection.resolved?.get(key)?.file ?? key.slice(pos + marker.length), key); }
			}
		} else {
			for (const source of roots) {
				const root = paths.resolve(source.root);
				if (root.excluded || root.source?.key !== source.key || token.isCancellationRequested) { continue; }
				if (!formEnabledRoot(source)) { unsupported(source); continue; }
				try { await configurationVersion(source); }
				catch (error) { fail(source, source.entry, error); continue; }
				await walk(source, source.root, []);
			}
		}
		targets.sort(targetCompare);
		return { targets, errors, unsupportedSourceKeys, complete: !token.isCancellationRequested && !errors.length,
			revision: stableHashParts(targets.map(t => t.targetKey)) };
	}
}
