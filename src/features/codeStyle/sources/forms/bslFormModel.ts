import type { CancellationToken } from 'vscode';
import { LocalCancellation } from '../../cache/hostCache';
import { checkCancellation } from '../../core/sourceError';
import type { InputGroup } from '../freshness/inputGroups';
import type { ResolvedSourcePath } from '../project/sourcePaths';

/** The group decides the request outcome, even when the model finishes first. */
export async function readBslFormModel<T>(group: InputGroup | undefined, files: readonly ResolvedSourcePath[],
	hasCfeDescriptor: boolean, token: CancellationToken, accept: () => void,
	read: (active: CancellationToken, confirmed?: Promise<void>) => Promise<T>): Promise<T> {
	const confirmed = (group?.inputs?.checked(group.uris) ?? Promise.resolve()).then(() => {
		checkCancellation(token);
		accept();
	});
	const inputs = group?.inputs;
	const [content, descriptor, module, entry] = files;
	const waitsForBsl = inputs?.files.get(module.uri)?.checked !== undefined ||
		!hasCfeDescriptor && inputs?.files.get(descriptor.uri)?.checked !== undefined;
	if (!inputs || !waitsForBsl) {
		await confirmed;
		return read(token);
	}

	const required = hasCfeDescriptor ? [content.uri, descriptor.uri, entry.uri] : [content.uri, entry.uri];
	const local = new LocalCancellation();
	const subscription = token.onCancellationRequested(() => local.cancel());
	const active: CancellationToken = {
		get isCancellationRequested() { return token.isCancellationRequested || local.token.isCancellationRequested; },
		onCancellationRequested: local.token.onCancellationRequested,
	};
	try {
		const reading = inputs.checked(required).then(() => {
			checkCancellation(active);
			return read(active, confirmed);
		});
		// A failed confirmation can end this request without awaiting the read.
		void reading.catch(() => {});
		await confirmed;
		return await reading;
	} catch (error) {
		local.cancel();
		throw error;
	} finally {
		subscription.dispose();
		local.dispose();
	}
}
