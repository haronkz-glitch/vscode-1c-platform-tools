import { fileUri } from '../../sources/project/sourcePaths';
import type { VerifiedInputs } from '../../sources/freshness/inputs';
import type { CommitTicket } from './contracts';

export function consistentMetadata(ticket: CommitTicket, inputs: VerifiedInputs, keyFor: (uri: string) => string): boolean {
	const { target, sourceVersion, projectKey } = ticket;
	if (ticket.project.key !== projectKey || target.projectKey !== projectKey ||
		!sourceVersion || inputs.files.get(inputs.targetUri)?.value !== sourceVersion) { return false; }
	const metadata = target.metadata;
	if (!metadata) { return !inputs.configuration && (!target.sourceVersion || target.sourceVersion === sourceVersion); }
	const root = keyFor(fileUri(metadata.configurationFile));
	if (root !== inputs.configuration || keyFor(fileUri(metadata.objectFile)) !== inputs.targetUri ||
		metadata.targetVersion !== sourceVersion || !metadata.configurationVersion) { return false; }
	const version = root === inputs.targetUri ? sourceVersion : ticket.dependencies.find(dep => keyFor(dep.uri) === root)?.version;
	return version === metadata.configurationVersion;
}
