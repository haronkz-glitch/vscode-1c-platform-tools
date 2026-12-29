import { selectFormParts } from '../../analysis/forms/formSelection';
import type { FormSelection, FormPartsReply } from '../../contracts/form';
import type { FileVersion } from '../../contracts/inputs';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { persistedVersion } from '../../core/sourceVersion';
import { bslSource } from '../project/sourceOwnership';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CancellationToken } from 'vscode';
import { pathKeyPrefix, stableHashParts, targetCompare, targetKeyOfPathKey } from '../../core/identity';
import type { CodeStyleError, ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection } from '../../contracts/sourceProvider';
import { groupOf } from '../freshness/inputGroups';
import { diskVersion, sourceInputs, stale } from '../freshness/inputs';
import { fileUri, filePath, sameFile, type ResolvedSourcePath } from '../project/sourcePaths';
import { readBslFormModel } from './bslFormModel';
import { FormsReader } from './formReads';
import { contentName, formAt, formDirectory, formEnabledRoot, type FormDirectoryLevel } from './formPaths';

function formKey(source: SourceRef, ref: ResolvedSourcePath) {
	return targetKeyOfPathKey(source, 'form', ref.key);
}

function formDescriptor(project: ProjectRef, source: SourceRef, ref: ResolvedSourcePath, location: NonNullable<ReturnType<typeof formAt>>,
	targetVersion: string, configurationVersion: string, targetKey = formKey(source, ref)): TargetDescriptor {
	return {
		projectKey: project.key, sourceKey: source.key, sourceKind: 'form', targetKey,
		uri: fileUri(ref.file), sourceVersion: targetVersion, sourceRoot: source.root, name: location.name, format: source.format,
		metadata: { configurationFile: source.entry, objectFile: ref.file, targetVersion, configurationVersion },
		form: { moduleUri: fileUri(location.module), descriptorUri: fileUri(location.descriptor), own: source.kind === 'configuration',
			ownerUri: location.ownerFile && fileUri(location.ownerFile), ownerFullName: location.ownerFullName },
	};
}

function ignoreMissing(error: unknown) {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
	return undefined;
}

export class FormSourceProvider extends FormsReader implements SourceProvider {
	readonly kind = 'form' as const;

	private async withSchema(project: ProjectRef, source: SourceRef, target: TargetDescriptor) {
		const schemaVersion = await this.metadataProvider.schemaVersion(project, source, target);
		return { ...target, metadata: { ...target.metadata!, schemaVersion } };
	}

	/** Internal BSL consumer: only its exact managed form's selected root names, no extra target execution. */
	async readBslFormContext(project: ProjectRef, target: TargetDescriptor, fileVersion: FileVersion, token: CancellationToken) {
		if (target.sourceKind !== 'bsl') { return; }
		checkCancellation(token);
		const inputs = sourceInputs(project), { paths } = inputs;
		const file = filePath(target.uri, true), source = bslSource(project, target, paths);
		const location = file && source && formAt(source, file);
		if (!file || !source || !location || location.role !== 'module') { return; }
		const ref = paths.resolve(location.content);
		const files = [ref, paths.resolve(location.descriptor), paths.resolve(location.module), paths.resolve(source.entry)];
		const uris = files.map(input => {
			input.admit(source.key);
			return fileUri(input.file);
		});
		const versions = await Promise.all(uris.map(uri => fileVersion(uri, { reason: 'direct' }).catch(ignoreMissing)));
		checkCancellation(token);
		if (versions.some(v => v === undefined)) { return; }
		let form: TargetDescriptor;
		try {
			// A vanished form skips the root read. Otherwise the current schema must succeed before reporting a version conflict.
			const targetVersion = await diskVersion(ref.file).catch(ignoreMissing);
			checkCancellation(token);
			if (targetVersion === undefined) { return; }
			const configurationVersion = await diskVersion(source.entry);
			checkCancellation(token);
			const descriptor = formDescriptor(project, source, ref, location, targetVersion, configurationVersion);
			form = await this.withSchema(project, source, descriptor);
		} catch (error) {
			checkCancellation(token);
			throw new SourceDataError('sourceReadFailed', String(error));
		}
		checkCancellation(token);
		if (!form.form || form.metadata?.schemaSupported === false) { return; }
		if (form.metadata?.targetVersion !== versions[0] || form.metadata?.configurationVersion !== versions[3] ||
			!sameFile(file, filePath(form.form.moduleUri, true) ?? '')) { stale(); }
		const hasCfeDescriptor = this.hasCfeDescriptor(source, location);
		const snapshot = await readBslFormModel(groupOf(fileVersion), files, hasCfeDescriptor, token,
			() => inputs.accept(form, ref),
			(active, confirmed) => this.readFormModelSnapshot(project, form, active, { confirmed }).catch(error => {
				if (!(error instanceof SourceDataError) || error.code !== 'unsupportedSource') { throw error; }
				return undefined;
			}));
		checkCancellation(token);
		if (!snapshot) { return; }
		snapshot.current();
		const verify = async () => {
			const current = await Promise.all(uris.map(uri => persistedVersion(uri)));
			if (current.some((v,i) => v !== versions[i])) { stale(); }
			if (hasCfeDescriptor && snapshot.origin !== versions[1]) { stale(); }
		};
		let compatibility: Promise<string|undefined> | undefined;
		return async (selection: FormSelection, dynamic: boolean): Promise<FormPartsReply> => {
			const [part] = selection.select;
			if (selection.select.length !== 1 || part.section !== 'callArguments' ||
				!part.filter || Object.keys(part.filter).join() !== 'names') { return {parts:[]}; }
			checkCancellation(token);
			const mode = dynamic ?
				await (compatibility ??= this.readConfiguration(project,form,token).then(c => c.compatibilityMode)) : undefined;
			checkCancellation(token);
			await verify();
			checkCancellation(token);
			const result = selectFormParts(snapshot.model, selection, () => checkCancellation(token));
			return mode === undefined ? result : {parts: result.parts.map(p => p.section==='callArguments' && p.projection ?
				{...p,projection:{...p.projection,compatibilityMode:mode}} : p)};
		};
	}

	async enumerate(project: ProjectRef, selection: SourceSelection, token: CancellationToken): Promise<SourceInventory> {
		const inputs = sourceInputs(project), { paths } = inputs;
		const targets: TargetDescriptor[] = [], errors: CodeStyleError[] = [], unsupportedSourceKeys: string[] = [];
		const versions = new Map<string, Promise<string>>(), seen = new Set<string>();
		const filter = selection.sourceKeys && new Set(selection.sourceKeys);
		const partial = selection.files !== undefined || selection.targetKeys !== undefined;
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
		const add = async (ref: ResolvedSourcePath, requested?: string) => {
			const { file, source } = ref;
			if (!source || filter && !filter.has(source.key) || ref.excluded || token.isCancellationRequested) { return; }
			if (!formEnabledRoot(source)) { unsupported(source); return; }
			const location = formAt(source, ref);
			if (location?.role !== 'content') { return; }
			const targetKey = formKey(source, ref);
			if (requested && requested !== targetKey || seen.has(targetKey)) { return; }
			seen.add(targetKey);
			try {
				const targetVersion = await diskVersion(ref.file).catch(partial ? ignoreMissing : undefined);
				if (targetVersion === undefined) { return; }
				const configVersion = await configurationVersion(source);
				const target = formDescriptor(project, source, ref, location, targetVersion, configVersion, targetKey);
				const supported = await this.withSchema(project, source, target);
				if (!token.isCancellationRequested && selection.allowsTarget?.(supported) !== false) {
					inputs.accept(supported, ref);
					targets.push(supported);
				}
			} catch (error) { fail(source, file, error); }
		};
		if (partial) {
			for (const uri of selection.files ?? []) {
				const file = selection.resolved?.get(uri)?.file ?? filePath(uri, true);
				if (file) { await add(paths.resolve(file)); }
			}
			for (const key of selection.targetKeys ?? []) {
				const marker = '|form|', pos = key.lastIndexOf(marker);
				if (pos >= 0) { await add(paths.resolve(selection.resolved?.get(key)?.file ?? key.slice(pos + marker.length)), key); }
			}
		} else {
			const children = paths.walkChildren();
			async function walk(source: SourceRef, directory: string, key: string, level: FormDirectoryLevel): Promise<void> {
				if (token.isCancellationRequested) { return; }
				try {
					const entries = await fs.readdir(directory, { withFileTypes: true });
					let prefix: string | undefined;
					for (const entry of entries) {
						if (token.isCancellationRequested) { return; }
						if (entry.isDirectory()) {
							const next = formDirectory(level, entry.name, source.format === 'edt');
							if (!next) { continue; }
							const childKey = children.childKey(prefix ??= pathKeyPrefix(key), entry.name);
							if (childKey !== undefined) { await walk(source, path.join(directory, entry.name), childKey, next); }
						} else if (level === 'content' && entry.isFile() && contentName(entry.name)) {
							const ref = children.file(directory, prefix ??= pathKeyPrefix(key), entry.name, source);
							if (ref) { await add(ref); }
						}
					}
				} catch (error) { fail(source, directory, error); }
			}
			const roots = paths.roots.filter(s => !filter || filter.has(s.key));
			for (const source of roots) {
				const root = paths.resolve(source.root);
				if (root.excluded || root.source?.key !== source.key || token.isCancellationRequested) { continue; }
				if (!formEnabledRoot(source)) { unsupported(source); continue; }
				try { await configurationVersion(source); }
				catch (error) { fail(source, source.entry, error); continue; }
				await walk(source, source.root, root.key, 'root');
			}
		}
		targets.sort(targetCompare);
		return { targets, errors, unsupportedSourceKeys, complete: !token.isCancellationRequested && !errors.length,
			revision: stableHashParts(targets.map(t => t.targetKey)) };
	}
}
