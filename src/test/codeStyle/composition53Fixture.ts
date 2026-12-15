import { createHostCache } from '../../features/codeStyle/cache/hostCache';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { MetadataProperties } from '../../features/codeStyle/contracts/targets';
import type { Composition } from '../../features/codeStyle/sources/metadata/composition/metadataComposition';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import type { Environment } from './helpers';

export async function fixture(e: Environment) {
	const { project, target } = e;
	const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root));
	let groups = 0, passes = 0, visits = 0;
	const byKey = new class extends Map<string, Composition['documents'][number]> {
		override *values() {
			passes++;
			for (const item of super.values()) { visits++; yield item; }
			return undefined;
		}
	}();
	const layers = new class extends Map<string, Composition['documents']> {
		override *values() {
			for (const items of super.values()) { groups++; yield items; }
			return undefined;
		}
	}();
	const snapshot: Composition = {
		revision: 0, complete: true, inventoryComplete: true, documents: [], unconfirmedSources: new Set(), stamp: '',
		properties: createHostCache(), groups: createHostCache(), relations: createHostCache(), consumers: new WeakMap(), layers,
		byKey, byName: new Map(), roots: ['cf', 'x', 'y'].map(key => ({ key, projectKey: project.key,
			root: e.dir, entry: e.dir + '/Configuration.xml', kind: key === 'cf' ? 'configuration' : 'extension', format: 'designer' })),
	};
	const descriptions = new Map<string, MetadataProperties>();
	const checks: string[] = [], reads: string[] = [];
	const version = (uri: string) => { checks.push(uri); return persistedVersion(uri); };
	provider.composition.snapshot = async (_project, _target, reader) => {
		if (reader.observe) { await reader(fileUri(snapshot.roots[0].entry), { reason: 'version' }); }
		return snapshot;
	};
	provider.read = async (_, { targetKey, uri, metadata }) => {
		reads.push(targetKey);
		return { kind: 'metadata', uri, version: metadata!.targetVersion!, dto: descriptions.get(targetKey) };
	};
	const add = async (fullName: string, props: Record<string, unknown>, sourceKey = 'cf') => {
		const [kind, name] = fullName.split('.');
		const targetKey = sourceKey + '-' + fullName;
		const objectFile = await e.write(targetKey + '.xml');
		const uri = fileUri(objectFile);
		const metadata = { objectFile, configurationFile: snapshot.roots[0].entry, targetVersion: await persistedVersion(uri) };
		const object = { sourceKey, targetKey, kind, name, fullName, displayName: fullName, uri };
		const item = { object, target: { ...target, sourceKey, targetKey, uri, metadata } };
		const key = fullName.toLowerCase();
		snapshot.byKey.set(targetKey, item);
		if (!snapshot.byName.has(key)) { snapshot.byName.set(key, item); }
		layers.set(key, [...layers.get(key) ?? [], item]);
		if (kind === 'Document') { snapshot.documents.push(item); }
		descriptions.set(targetKey, { kind, internalName: name, objectBelonging: sourceKey === 'cf' ? 'Own' : 'Adopted', ...props });
		return object;
	};
	return { provider, add, snapshot, version, checks, reads, groups: () => groups, selection: () => [passes, visits] };
}
