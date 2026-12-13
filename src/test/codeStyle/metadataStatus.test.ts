import * as assert from 'node:assert/strict';
import syncFs from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import { logger } from '../../shared/logger';
import * as vscode from 'vscode';
import { SEVERITIES } from '../../features/codeStyle/contracts/diagnostics';
import type { PairState } from '../../features/codeStyle/core/types';
import { storedFieldTypeKey, tabularSectionPath } from '../../features/codeStyle/core/metadata/metadataPropertyKeys';
import { aggregateMetadataStatus, subtreeStatus } from '../../features/codeStyle/presentation/metadataStatus';
import { MetadataBadgeCache } from '../../features/codeStyle/presentation/metadataBadge';
import { composeBadgeSvg } from '../../features/metadata/objectBelonging';
import { environment } from './helpers';

suite('Code Style: сводное состояние метаданных', () => {
	test('две причины поля, пределы табличной части и приоритет четырёх уровней', async () => {
		const env = await environment();
		try {
			const simple = storedFieldTypeKey('attributes', 'Поле');
			const nested = storedFieldTypeKey('attributes', 'Поле', 'Товары');
			const opaque = storedFieldTypeKey('attributes', 'Поле', 'Услуги');
			const pair: PairState = { ...await env.ticket(), ...env.target, status: 'completed', stale: false,
				checkedPropertyKeys: [simple, nested], unverifiedPropertyKeys: [opaque] };
			const pairs = SEVERITIES.map(ruleId => ({ ...pair, ruleId }));
			const findings = SEVERITIES.map(severity => ({ ...env.issue(severity, severity), severity,
				propertyFindings: [{ propertyKey: nested, message: severity }] }));
			for (let i = 0; i < SEVERITIES.length; i++) {
				const active = SEVERITIES.slice(i);
				const status = aggregateMetadataStatus(active, pairs, findings);
				for (const node of [status, subtreeStatus(status, 'tabularSections'), subtreeStatus(status, tabularSectionPath('Товары')),
					status.fields[nested]]) {
					assert.equal(node.state, active[0]);
					assert.deepEqual(node.tooltip.split('\n'), active);
				}
				assert.equal(status.fields[simple]?.state, 'valid');
				assert.equal(subtreeStatus(status, 'attributes').state, 'valid');
				assert.equal(subtreeStatus(status, tabularSectionPath('Услуги')).state, 'neutral');
				assert.equal(status.fields[opaque], undefined);
			}
			const partial = aggregateMetadataStatus(SEVERITIES, pairs.slice(1), findings);
			assert.equal(partial.state, 'warning');
			assert.equal(partial.fields[simple], undefined);
			assert.equal(subtreeStatus(partial, 'attributes').state, 'neutral');
			assert.equal(aggregateMetadataStatus(SEVERITIES, pairs, []).state, 'neutral');
			const clean = aggregateMetadataStatus(SEVERITIES, pairs.map(p => ({ ...p, unverifiedPropertyKeys: [] })), []);
			assert.equal(clean.state, 'valid');
			assert.equal(subtreeStatus(clean, 'forms').state, 'neutral');
			assert.equal(aggregateMetadataStatus(['error', 'warning'], [pairs[0], { ...pairs[1], status: 'cancelled' }], []).state, 'neutral');
		} finally { await env.cleanup(); }
	});

	test('SVG сохраняет пиктограмму и три значка поставщика, кеш учитывает источник, тему и уровень', async () => {
		const env = await environment();
		try {
			const original = '<svg viewBox="2 3 32 32"><path fill="#abcdef" d="M2 3h2v2z"/></svg>';
			const base = composeBadgeSvg(original, ['support', 'locked', 'editingOff'], 'light');
			const baseContents = base.slice(0, base.lastIndexOf('</svg>'));
			const storage = vscode.Uri.file(path.join(env.root, 'globalStorage'));
			const cache = new MetadataBadgeCache(storage);
			const paths = new Set<string>();
			for (const directory of ['first', 'second']) {
				const file = vscode.Uri.file(await env.write(directory + '/base.svg', base));
				const icon = { light: file, dark: file };
				for (const level of [...SEVERITIES, 'valid'] as const) {
					const composed = cache.decorate(icon, level);
					for (const theme of ['light', 'dark'] as const) {
						const dest = composed[theme].fsPath;
						assert.ok(dest.startsWith(storage.fsPath + path.sep));
						assert.ok(!paths.has(dest));
						paths.add(dest);
						const svg = await fs.readFile(dest, 'utf8');
						assert.ok(svg.startsWith(baseContents));
						assert.match(svg.slice(baseContents.length), /translate\(2 3\) scale\(2\)/);
						const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
						assert.equal(new Set(ids).size, ids.length);
						assert.equal(cache.decorate(icon, level)[theme], composed[theme]);
					}
				}
				assert.equal(await fs.readFile(file.fsPath, 'utf8'), base);
			}
			const broken = vscode.Uri.file(await env.write('broken.svg', '<svg/>'));
			const light = vscode.Uri.file(await env.write('light.svg', base));
			const icon = { light, dark: broken };
			const warn = mock.method(logger, 'warn', () => undefined);
			try {
				assert.equal(cache.decorate(icon, 'error'), icon);
				assert.equal(warn.mock.callCount(), 1);
				assert.equal(await fs.readFile(broken.fsPath, 'utf8'), '<svg/>');
				await fs.writeFile(broken.fsPath, base);
				const read = mock.method(syncFs, 'readFileSync');
				const write = mock.method(syncFs, 'writeFileSync');
				try {
					assert.equal(cache.decorate(icon, 'error'), icon);
					assert.equal(read.mock.callCount(), 0);
					assert.equal(write.mock.callCount(), 0);
				} finally { read.mock.restore(); write.mock.restore(); }
				assert.equal(warn.mock.callCount(), 1);
				assert.notEqual(cache.decorate(icon, 'warning'), icon);
				const other = new MetadataBadgeCache(vscode.Uri.file(path.join(env.root, 'other')));
				assert.notEqual(other.decorate(icon, 'error'), icon);
				assert.equal(await fs.readFile(light.fsPath, 'utf8'), base);
				assert.equal(await fs.readFile(broken.fsPath, 'utf8'), base);
			} finally { warn.mock.restore(); }
		} finally { await env.cleanup(); }
	});
});
