import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CancellationToken } from 'vscode';
import { stableHashParts, targetCompare, targetKeyOfPathKey } from '../../core/identity';
import type { CodeStyleError, ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { SourceInventory, SourceProvider, SourceSelection } from '../../contracts/sourceProvider';
import { diskVersion, sourceInputs } from '../freshness/inputs';
import { fileUri, filePath, sameFile } from '../project/sourcePaths';
import { FormsReader } from './formReads';
import { contentName, formAt, formDirectory, formEnabledRoot } from './formPaths';

export class FormSourceProvider extends FormsReader implements SourceProvider {
	readonly kind = 'form' as const;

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
