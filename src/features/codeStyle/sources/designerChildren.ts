import { XMLParser } from 'fast-xml-parser';
import { readPersisted } from '../core/sourceVersion';
import type { ProjectRef, SourceRef } from '../core/types';
import { fileUri } from './projectSource';

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: false, removeNSPrefix: true });
type Entry = { readonly version: string; readonly children: Promise<unknown> }
	| { readonly version: string; readonly error: unknown; readonly retryAt: number };

export class DesignerChildren {
	private readonly configurations = new WeakMap<ProjectRef, Map<string, Entry>>();

	read(project: ProjectRef, root: SourceRef, version: string): Promise<unknown> {
		let roots = this.configurations.get(project);
		if (!roots) { this.configurations.set(project, roots = new Map()); }
		const previous = roots.get(root.key);
		const retry = previous?.version === version;
		if (retry) {
			if ('children' in previous) { return previous.children; }
			if (performance.now() < previous.retryAt) { return Promise.reject(previous.error); }
		}
		const children = readPersisted(fileUri(root.entry), version).then(({ text }) => {
			try { return xml.parse(text).MetaDataObject?.Configuration?.ChildObjects; }
			catch (error) {
				// Only consecutive parser failures delay the next request.
				if (roots.get(root.key) === entry) {
					roots.set(root.key, { version, error, retryAt: retry ? performance.now() + 1000 : 0 });
				}
				throw error;
			}
		}, error => {
			if (roots.get(root.key) === entry) { roots.delete(root.key); }
			throw error;
		});
		const entry = { version, children };
		roots.set(root.key, entry);
		return children;
	}
}
