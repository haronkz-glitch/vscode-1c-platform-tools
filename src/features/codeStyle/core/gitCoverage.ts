import { filePath, sameOrUnderPathKey } from '../sources/project/projectSource';
import { repositoryOwner } from '../git/gitRepositories';
import type { CheckScope } from './checkScope';
import { keyOfPath } from './identity';
import { scanFileKind, scanTargetPath } from './scanSelection';
import type { CodeStyleError, SourceKind } from '../contracts/targets';
import type { IssueFilter, ScanScope } from './types';

export function isGitError(error: CodeStyleError): boolean {
	return error.code === 'gitStatusFailed' || error.code === 'gitDiscoveryFailed';
}

export function gitErrorKey(error: CodeStyleError): string {
	return JSON.stringify([error.projectKey, error.sourceKey, error.repositoryKey, error.code,
		error.repositoryKey ? undefined : error.path]);
}

export function gitCoverage(check: CheckScope, enabled: (sourceKey: string) => boolean,
	request?: ScanScope, filter?: IssueFilter, failures = check.git?.errors): { errors: CodeStyleError[]; available: boolean } {
	const git = check.git;
	if (check.mode !== 'changes' || !git || !failures) { return { errors: [], available: false }; }
	const sources = git.sources.filter(source => enabled(source.sourceKey) &&
		(!request?.sourceKeys || request.sourceKeys.includes(source.sourceKey)) &&
		(!filter?.sourceKey || filter.sourceKey === source.sourceKey));
	const sourceKeys = new Set(sources.map(source => source.sourceKey));
	const selectedKeys = new Set(sources.flatMap(source => source.repositoryKeys));
	if (request?.mode !== 'partial' && !filter?.uri && !filter?.targetKey) {
		return {
			errors: failures.filter(error => error.sourceKey ? sourceKeys.has(error.sourceKey) :
				!filter?.sourceKey && !request?.sourceKeys),
			available: git.repositories.some(repository => selectedKeys.has(repository.repositoryKey) && repository.state === 'available'),
		};
	}

	const files = new Set<string>();
	const allowsKind = (kind: SourceKind | undefined) => !request?.sourceKinds ||
		(kind !== undefined && request.sourceKinds.includes(kind));
	for (const uri of [...(request?.files ?? []), ...(filter?.uri ? [filter.uri] : [])]) {
		const file = filePath(uri);
		if (file && allowsKind(scanFileKind(file))) { files.add(file); }
	}
	for (const target of [...(request?.targetKeys ?? []), ...(request?.pairs ?? []).map(pair => pair.targetKey),
		...(filter?.targetKey ? [filter.targetKey] : [])]) {
		const descriptor = scanTargetPath(target, file => check.changed?.sourceForFile(file)?.key);
		if (descriptor && allowsKind(descriptor.kind)) { files.add(descriptor.file); }
	}
	const repositories = git.repositories.map(repo => ({ ...repo, root: repo.repositoryRoot, key: repo.repositoryKey }));
	const errors = new Map<string, CodeStyleError>();
	let available = false;
	for (const file of files) {
		const source = check.changed?.sourceForFile(file);
		if (!source || !sourceKeys.has(source.key)) { continue; }
		const key = keyOfPath(file);
		const owner = repositoryOwner(repositories, key);
		let blocked = false;
		for (const error of failures) {
			if (error.sourceKey && error.sourceKey !== source.key) { continue; }
			const failed = error.path && keyOfPath(error.path);
			const matches = error.repositoryKey ? error.repositoryKey === owner?.key : failed &&
				sameOrUnderPathKey(key, failed) && (!owner || sameOrUnderPathKey(failed, source.projectKey));
			if (matches) { blocked = true; errors.set(gitErrorKey(error), error); }
		}
		available ||= !blocked && owner?.state === 'available';
	}
	return { errors: [...errors.values()], available };
}
