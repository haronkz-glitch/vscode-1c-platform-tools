import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import * as identity from '../../features/codeStyle/core/identity';
import * as versions from '../../features/codeStyle/core/sourceVersion';
import * as projects from '../../features/codeStyle/sources/projectSource';
import type { BslMetadataSource } from '../../features/codeStyle/sources/bslMetadataSource';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadataSource';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { deferred, environment, type Environment, token } from './helpers';
import { loadSubject } from './loadSubject';

async function designer(e: Environment) {
	let now = 1000, reads = 0;
	const valid = '<MetaDataObject><Configuration><ChildObjects/></Configuration></MetaDataObject>';
	let load = async () => valid;
	const config = await loadSubject('sources/designerChildren.ts', {
		'fast-xml-parser': { XMLParser }, './projectSource': projects,
		'../core/sourceVersion': { readPersisted: async () => { reads++; return { text: await load() }; } },
	}, { performance: { now: () => now } });
	const subject = await loadSubject<{ BslMetadataSource: typeof BslMetadataSource }>('sources/bslMetadataSource.ts', {
		'node:path': path, 'node:fs/promises': {}, '../../../shared/fileVersion': {}, '../../../shared/objectPaths': {},
		'../../../shared/projectLayout': {}, '../../edt/edtSourceBridge': {}, '../../edt/edtRunner': {},
		'../../metadata/isAdopted': {}, '../core/identity': identity, '../core/sourceVersion': versions,
		'./bslStandardAttributes': {}, './projectSource': projects, './designerChildren': config,
	});
	const source = new subject.BslMetadataSource(new MetadataSourceProvider(createMockExtensionContext(e.root)));
	const read = (version = 'A', project = e.project) => source.read(project, e.target,
		{ kind: 'Catalog', name: 'Test' }, async () => version, token);
	return { read, valid, reads: () => reads, advance: (ms: number) => { now += ms; },
		load: (fn: typeof load) => { load = fn; } };
}

suite('Code Style: повторные чтения Configuration.xml', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('ID-042-04-0004: потребители делят один отказ, после временной ошибки версия прежняя', async () => {
		const h = await designer(e);
		for (const code of ['EACCES', 'cancelled', 'dirtySource', 'staleSource']) {
			const error = new versions.SourceDataError(code, code);
			h.load(async () => { throw error; });
			const before = h.reads();
			for (let i = 1; i <= 3; i++) {
				await Promise.all([h.read(), h.read()].map(result => assert.rejects(result, reason => reason === error)));
				assert.equal(h.reads(), before + i);
			}
		}
		h.load(async () => h.valid);
		await Promise.all([h.read(), h.read()]);
		assert.equal(h.reads(), 13);
	});

	test('ID-042-04-0004: после двух отказов парсера один повтор в секунду до восстановления', async () => {
		const h = await designer(e);
		h.load(async () => '<!--');
		const failure = () => h.read().then(() => assert.fail('Ожидался отказ парсера'), error => error);
		const [one, other] = await Promise.all([failure(), failure()]);
		assert.match(one.message, /Comment is not closed/);
		assert.equal(other, one);
		assert.equal(h.reads(), 1);
		const two = await failure();
		assert.notEqual(one, two);
		for (let i = 0; i < 100; i++) { assert.equal(await failure(), two); }
		h.advance(999);
		assert.equal(await failure(), two);
		assert.equal(h.reads(), 2);
		h.advance(1);
		const third = await failure();
		assert.notEqual(third, two);
		h.load(async () => h.valid);
		h.advance(999);
		assert.equal(await failure(), third);
		assert.equal(h.reads(), 3);
		h.advance(1);
		await h.read();
		await h.read();
		assert.equal(h.reads(), 4);
	});

	test('ID-042-04-0004: смена проекта или версии снимает ограничение', async () => {
		const h = await designer(e);
		h.load(async () => '<!--');
		for (let i = 0; i < 3; i++) { await assert.rejects(h.read()); }
		h.load(async () => h.valid);
		await h.read('A', { ...e.project });
		await assert.rejects(h.read());
		await h.read('B');
		await h.read('A');
		assert.equal(h.reads(), 5);
	});

	for (const fails of [false, true]) {
		test('ID-042-04-0004: поздний отказ A₁ сохраняет ' + (fails ? 'ограничение' : 'успех') + ' A₂ после B', async () => {
			const h = await designer(e);
			const started = deferred<void>(), old = deferred<string>();
			h.load(async () => { started.resolve(); return old.promise; });
			const first = h.read();
			await started.promise;
			h.load(async () => h.valid);
			await h.read('B');
			if (fails) {
				h.load(async () => '<!--');
				await assert.rejects(h.read());
				await assert.rejects(h.read());
			} else { await h.read(); }
			old.resolve('<!--');
			await assert.rejects(first);
			if (fails) { await assert.rejects(h.read()); }
			else { await h.read(); }
			assert.equal(h.reads(), fails ? 4 : 3);
		});
	}
});
