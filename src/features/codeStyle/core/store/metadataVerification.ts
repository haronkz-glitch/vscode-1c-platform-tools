import * as vscode from 'vscode';
import { prepareProjectSources } from '../../sources/project/projectSource';
import type { CommitTicket } from './contracts';

/** Verify files and symlink boundaries inside Store rather than trusting the planner. */
export async function verifyCurrentVersions(ticket: CommitTicket, keyFor: (uri: string) => string, allowDirty = false): Promise<boolean | 'appeared'> {
	if (!ticket.sourceVersion) { return false; }
	const metadata = ticket.target.metadata;
	if (metadata?.targetVersion && metadata.targetVersion !== ticket.sourceVersion) { return false; }
	if (ticket.project.key !== ticket.projectKey || ticket.target.projectKey !== ticket.projectKey) { return false; }
	const files = prepareProjectSources(ticket.project).ownedUris();
	const versions = new Map<string, string | null>();
	const verify = async (uri: string, version: string | null, sourceKey?: string) => {
		const key = keyFor(uri);
		if (!versions.has(key)) {
			try {
				const read = allowDirty && version !== null ? files.ensure : files.saved;
				versions.set(key, await read(uri, sourceKey));
			} catch (error) {
				if (version !== null || (error as NodeJS.ErrnoException).code !== 'ENOENT') { return false; }
				versions.set(key, null);
			}
		}
		if (versions.get(key) === version) { return true; }
		return version === null ? 'appeared' as const : false;
	};
	if (await verify(ticket.target.uri, ticket.sourceVersion, ticket.target.sourceKey) !== true) { return false; }
	if (metadata?.configurationVersion) {
		const uri = keyFor(vscode.Uri.file(metadata.configurationFile).toString());
		const revision = keyFor(ticket.target.uri) === uri ? ticket.sourceVersion :
			ticket.dependencies.find((dep) => keyFor(dep.uri) === uri)?.version;
		if (revision !== metadata.configurationVersion) { return false; }
	}
	for (const dependency of ticket.dependencies) {
		const result = await verify(dependency.uri, dependency.version);
		if (result !== true) { return result; }
	}
	return true;
}
