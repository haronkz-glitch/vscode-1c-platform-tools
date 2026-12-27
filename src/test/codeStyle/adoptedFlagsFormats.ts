import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import type { ScanResult } from '../../features/codeStyle/core/types';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import type { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { messageProviderMetadata } from './task119Fixtures';
import type { Environment } from './helpers';
import { metadataRuntime, metadataWriter } from './roleRightsFormats';

export async function checkAdoptedFlags(e: Environment, format: 'designer' | 'edt', jar: string,
	sources: SourceRegistry, ids: string[], scan: () => Promise<ScanResult>) {
	const edt = format === 'edt';
	const dir = e.dir + '.extension';
	e.project.layout.configuration = { dir: e.dir, format, name: 'Test', isExtension: false };
	e.project.layout.extensions.push({ dir, format, name: 'Extension', isExtension: true });
	const write: Environment['write'] = (file, text) => e.write(path.relative(e.dir, path.join(dir, file)), text);
	const base = metadataWriter(e.write, format);
	const extension = metadataWriter(write, format);
	const field = (key: string, value: boolean | string) => {
		const tag = edt ? key : key[0].toUpperCase() + key.slice(1);
		return `<${tag}>${value}</${tag}>`;
	};
	const module = edt ? '<commonModules>CommonModule.Test</commonModules>' : '<CommonModule>Test</CommonModule>';
	const adopted = field('objectBelonging', 'Adopted');
	await base('Configuration', 'Configuration', 1, module);
	await extension('Configuration', 'Configuration', 2, module, adopted);
	const client = { clientManagedApplication: true, clientOrdinaryApplication: false, server: false, externalConnection: false };
	const server = { clientManagedApplication: false, clientOrdinaryApplication: false, server: true, externalConnection: false };
	const mixed = { ...server, clientOrdinaryApplication: true, server: false, externalConnection: true };
	const flags = (values: typeof client) => Object.entries(values).map(([key, value]) => field(key, value)).join('');
	const local = await extension('CommonModule', 'Test', 3, '',
		adopted + field('extendedConfigurationObject', '00000000-0000-4000-8000-000000000004') + flags(server));
	const file = await write(edt ? 'src/CommonModules/Test/Module.bsl' : 'CommonModules/Test/Ext/Module.bsl',
		'Message("hello");\nPredefinedValue("Catalog.X.Default");');
	e.target = { ...e.target, uri: fileUri(file) };
	const provider = new MetadataSourceProvider(createMockExtensionContext(e.root, e.root), key => e.store.inventoryRevision(key));
	sources.get('bsl')!.readCommonModuleFlags = provider.readCommonModuleFlags.bind(provider);
	sources.get('bsl')!.readMetadataProperties = await messageProviderMetadata(format,e.write);
	const check = async (expected: typeof client | null) => {
		const result = await scan();
		assert.deepEqual(result.pairs.map(pair => pair.status), ids.map(() => 'completed'), JSON.stringify(result.errors));
		const issues = e.store.getIssues();
		assert.deepEqual(JSON.parse(issues.find(issue => issue.ruleId === 'probe')!.message), expected);
		assert.equal(issues.some(issue => issue.ruleId === 'bsp-predefined-values'), expected === client);
		const message = issues.find(issue => issue.ruleId === 'bsp-reuse')?.message;
		if (expected === client || expected === server) {
			assert.match(message ?? '', expected === client ? /^Используйте ОбщегоНазначенияКлиент\./ : /^Используйте ОбщегоНазначения\./);
		} else {
			assert.equal(message,undefined,'external/unknown: сообщение не предлагает неподтверждённый БСП');
		}
		if (!expected) {
			assert.equal(result.pairs.filter(pair => pair.unchecked?.some(reason => reason.code === 'common-module-flags')).length, 1);
		}
	};
	const invalidate = (descriptor: string) => {
		assert.deepEqual(e.store.invalidateUri(fileUri(descriptor)).map(pair => pair.ruleId).sort(), [...ids].sort());
	};
	const runtime = metadataRuntime(e.root, jar);
	try {
		await check(null);
		invalidate(await base('CommonModule', 'Test', 4, '', flags(client)));
		await check(client);
		invalidate(await base('CommonModule', 'Test', 4, '', flags(server)));
		await check(server);
		invalidate(await base('CommonModule', 'Test', 4, '', flags(mixed)));
		await check(mixed);
		invalidate(local);
	} finally {
		runtime.mock.restore();
		await stopMdSparrowResidents();
	}
}
