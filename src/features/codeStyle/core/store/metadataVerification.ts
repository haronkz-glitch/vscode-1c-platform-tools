import * as vscode from 'vscode';
import { ensureOwnedUri } from '../../sources/project/projectSource';
import { assertSavedCanonical, persistedVersion } from '../sourceVersion';
import type { CommitTicket } from './contracts';

/** Verify files and symlink boundaries inside Store rather than trusting the planner. */
export async function verifyCurrentVersions(ticket: CommitTicket, keyFor: (uri: string) => string, allowDirty = false): Promise<boolean | 'appeared'> {
	if (!ticket.sourceVersion) { return false; }
	const metadata = ticket.target.metadata;
	if (metadata?.targetVersion && metadata.targetVersion !== ticket.sourceVersion) { return false; }
	const verify = async (uri: string, version: string, sourceKey?: string): Promise<boolean> => {
		try {
			await ensureOwnedUri(ticket.project, uri, sourceKey);
			return (await persistedVersion(uri, allowDirty)) === version;
		} catch { return false; }
	};
	if (ticket.project.key !== ticket.projectKey || ticket.target.projectKey !== ticket.projectKey ||
		!(await verify(ticket.target.uri, ticket.sourceVersion, ticket.target.sourceKey))) { return false; }
	if (metadata?.configurationVersion) {
		const uri = keyFor(vscode.Uri.file(metadata.configurationFile).toString());
		const revision = keyFor(ticket.target.uri) === uri ? ticket.sourceVersion :
			ticket.dependencies.find((dep) => keyFor(dep.uri) === uri)?.version;
		if (revision !== metadata.configurationVersion) { return false; }
	}
	for (const dependency of ticket.dependencies) {
		if (dependency.version === null) {
			try {
				assertSavedCanonical(keyFor(dependency.uri));
				await ensureOwnedUri(ticket.project, dependency.uri);
				return 'appeared';
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { return false; }
			}
		} else if (!(await verify(dependency.uri, dependency.version))) { return false; }
	}
	return true;
}
