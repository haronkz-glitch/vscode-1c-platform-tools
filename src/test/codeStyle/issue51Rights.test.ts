import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { mock } from 'node:test';
import { serialize } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import type { RoleRightsData, RoleRightsObject } from '../../features/codeStyle/core/metadata/roleRights';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { MetadataObjectIdentity } from '../../features/codeStyle/contracts/targets';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { roleRightsResult } from '../../features/codeStyle/ruleApi/roleRightsResult';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import type { HostMessage, WorkerMessage } from '../../features/codeStyle/workers/workerProtocol';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { issuedTicket, effective, environment, token } from './helpers';

const requireFile = createRequire(__filename);
const file = fixturePath('..', '..', '..', 'user-rules', 'right-related-role-consistency.js');
const rule = requireFile(file) as RuleDefinition;

suite('Code Style #51: непроверенность прав', () => {
	test('#93: правило отбирает права младшей роли и сохраняет результат со старым API', async () => {
		const junior = { name: 'ReadGoods', sourceKey: 'configuration' };
		const senior = { name: 'EditGoods', sourceKey: junior.sourceKey };
		const goods = { fullName: 'Catalog.Goods', name: 'Goods', kind: 'Catalog', displayName: 'Справочник.Товары' };
		const issueLocation = { uri: 'file:///senior-rights.xml', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
		const catalog: RoleRightsData = {
			status: 'ready', roleName: senior.name, rightsUri: issueLocation.uri,
			rightsByKind: { Catalog: ['Read'] }, setForNewObjects: false, complete: true,
			objects: [goods, { ...goods, fullName: 'Catalog.Other' }], records: [],
		};
		const explicit = { fullName: goods.fullName, name: 'Read', value: true, restricted: false };
		const incomplete = { key: 'role-rights-source-unverified', reason: 'Нет подтверждения полноты прав.' };
		for (const scenario of ['difference', 'match', 'incomplete'] as const) {
			const younger = roleRightsResult({ ...catalog, roleName: junior.name, records: [explicit] }, () => {});
			const older = roleRightsResult({
				...catalog, records: scenario === 'match' ? [explicit] : [],
				...(scenario === 'incomplete' && { complete: false, incomplete }),
			}, () => {});
			assert.ok(younger.status === 'ready' && older.status === 'ready');
			const youngerRights = younger.effectiveRights;
			const olderRights = older.effectiveRights, olderRight = older.effectiveRight;
			const calls: unknown[][] = [];
			async function check(legacy: boolean) {
				return rule.check({
					target: senior,
					checkCancellation() {},
					metadata: {
						list: async () => ({ status: 'ready', complete: true, objects: [junior] }),
						roleRights: async (role?: typeof junior) => {
							calls.push(['roleRights', role]);
							if (role) {
								return { ...younger, effectiveRights: (...args: Parameters<typeof youngerRights>) => {
									calls.push(['junior', ...args]);
									return legacy ? youngerRights(args[0]) : youngerRights(...args);
								} };
							}
							return {
								...older,
								effectiveRight: legacy ? undefined : (...args: Parameters<typeof olderRight>) => {
									calls.push(['senior.point', ...args]);
									return olderRight(...args);
								},
								effectiveRights: (...args: Parameters<typeof olderRights>) => {
									calls.push(['senior.enumerate', ...args]);
									return olderRights(args[0]);
								},
							};
						},
					},
				} as unknown as Parameters<typeof rule.check>[0]);
			}
			const selection = [['roleRights', undefined], ['roleRights', junior], ['junior', 'Read', { includeDenied: false }]];
			const current = await check(false);
			assert.deepEqual(calls.splice(0), [...selection, ['senior.point', goods.fullName, 'Read']]);
			assert.deepEqual(await check(true), current);
			assert.deepEqual(calls, [...selection, ['senior.enumerate', 'Read']]);
			assert.ok('issues' in current);
			assert.equal(current.issues?.length, scenario === 'difference' ? 1 : 0);
			if (scenario === 'difference') {
				assert.deepEqual(current.issues?.[0], {
					anchor: 'catalog.goods:read', location: issueLocation,
					message: 'Роль „EditGoods“ не содержит право „Read“ объекта „Справочник.Товары“, предоставленное связанной роли „ReadGoods“. Проверьте согласованность прав связанных ролей.',
				});
			}
			assert.deepEqual(current.unchecked, scenario === 'incomplete' ? [{ code: incomplete.key, reason: incomplete.reason }] : []);
			assert.deepEqual(current.unverifiedPropertyKeys, []);
		}
	});

	test('#47 переносит одну общую причину для 1 и 200 объектов, явное замечание остаётся', async function () {
		this.timeout(30_000);
		const e = await environment();
		const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
		const worker = (requireFile('node:worker_threads') as { Worker: typeof Worker }).Worker.prototype;
		const inbound = mock.method(worker, 'emit');
		const outbound = mock.method(worker, 'postMessage');
		try {
			await pool.start();
			const source = sourceRoots(e.project)[0];
			const configurationFile = path.join(e.dir, 'Configuration.xml');
			const configurationVersion = await persistedVersion(fileUri(configurationFile));
			const target = async (name: string) => {
				const objectFile = await e.write(`Roles/${name}.xml`);
				await e.write(`Roles/${name}/Ext/Rights.xml`);
				const uri = fileUri(objectFile);
				return {
					...e.target, uri, sourceKind: 'metadata' as const, objectType: 'Role', name,
					targetKey: targetKeyOf(source, 'metadata', objectFile),
					metadata: { objectFile, targetVersion: await persistedVersion(uri), configurationFile, configurationVersion },
				};
			};
			const senior = await target('EditGoods');
			const junior = await target('ReadGoods');
			const roles: MetadataObjectIdentity[] = [senior, junior].map(({ sourceKey, targetKey, name, uri }) => ({
				sourceKey, targetKey, kind: 'Role', name, fullName: 'Role.' + name, displayName: 'Роль.' + name, uri,
			}));
			const engine = new CodeStyleEngine();
			const bindings = new Map([[rule.id, { id: rule.id, kind: 'module' as const, definitionRevision: 1, path: file, fingerprint: fingerprint(file) }]]);
			const settings = { [rule.id]: { ...effective, area: rule.area, category: rule.category, severity: rule.defaultSeverity } };
			const reason = { key: 'role-rights-source-unverified', reason: 'Нет подтверждения полноты прав.' };
			e.store.setRuleRevisions(e.project.key, { [rule.id]: effective.revision });
			let sequence = 0;
			let previousBytes: number | undefined;
			for (const [width, complete] of [[1, false], [200, false], [200, true]] as const) {
				inbound.mock.resetCalls();
				outbound.mock.resetCalls();
				const objects: RoleRightsObject[] = Array.from({ length: width }, (_, i) => ({
					kind: 'Catalog', name: 'Item' + i, fullName: 'Catalog.Item' + i, displayName: 'Справочник.Item' + i,
				}));
				const provider: SourceProvider = {
					kind: 'metadata', enumerate: async () => assert.fail('Цель уже известна'), read: async () => assert.fail(),
					listMetadata: async () => ({ status: 'ready', objects: roles, complete: true }),
					resolveRole: async (_project, _target, ref) =>
						typeof ref === 'object' && ref.targetKey === junior.targetKey ? junior : undefined,
					readRoleRights: async (_project, role) => ({
						status: 'ready', roleName: role.name!, rightsUri: fileUri(path.join(e.dir, 'Roles', role.name!, 'Ext', 'Rights.xml')),
						complete, ...(complete ? { setForNewObjects: false } : { incomplete: reason }),
						rightsByKind: { Catalog: ['Read', 'Insert', 'Update', 'Delete'] }, objects,
						records: [{ fullName: objects[0].fullName, name: 'Read', value: role.name === junior.name, restricted: false }],
					}),
				};
				const result = await engine.checkTarget(e.project, senior, provider, [rule], settings, token, () => 0,
					undefined, undefined, { runId: 'rights51-' + ++sequence, bindings, pool,
						dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() });
				assert.equal(result.pairs.length, 1);
				const [pair] = result.pairs;
				assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
				assert.equal(pair.issues.length, 1);
				assert.deepEqual(pair.unverifiedPropertyKeys, []);
				assert.deepEqual(pair.unchecked ?? [], complete ? [] : [{ code: reason.key, reason: reason.reason }]);
				const packets = inbound.mock.calls.flatMap(({ arguments: [event, value] }) => event === 'message'
					? [value as WorkerMessage] : []);
				const rightsRequests = packets.flatMap(message => message.type === 'sourceRequest' && message.request.kind === 'readRoleRights'
					? [message.requestId] : []);
				const rightsReplies = outbound.mock.calls.flatMap(({ arguments: [value] }) => {
					const message = value as HostMessage;
					return message.type === 'sourceResponse' && message.ok && rightsRequests.includes(message.requestId) ? [message] : [];
				});
				assert.equal(rightsReplies.length, 2);
				const results = packets.filter(message => message.type === 'result');
				assert.equal(results.length, 1);
				assert.ok(await e.store.commit(issuedTicket(e.store, { ...await e.ticket(sequence, rule.id), target: senior,
					sourceVersion: senior.metadata.targetVersion, dependencies: pair.dependencies }), pair.issues,
				pair.checkedPropertyKeys, pair.unverifiedPropertyKeys, pair.unchecked));
				const stored = e.store.query({ projectKey: e.project.key, targetKey: senior.targetKey, ruleId: rule.id }).pairStates[0];
				assert.deepEqual(stored.unchecked, pair.unchecked);
				const uncheckedBytes = pair.unchecked?.length ? serialize(pair.unchecked).length : 0;
				if (!complete) {
					if (previousBytes === undefined) { previousBytes = uncheckedBytes; }
					else { assert.equal(uncheckedBytes, previousBytes); }
				}
				console.log('Issue51 rights ' + JSON.stringify({ width, complete, uncheckedBytes,
					outboundRightsBytes: rightsReplies.reduce((sum, message) => sum + serialize(message).length, 0),
					inboundResultBytes: serialize(results[0]).length }));
				if (width === 1) {
					const legacy = { ...rule, id: 'legacy-issue51-role', minPlatformToolsVersion: '0.9.40-rev8' };
					const legacyFile = await e.write('legacy-issue51-role.cjs',
						`module.exports = { ...require(${JSON.stringify(file)}), id: ${JSON.stringify(legacy.id)}, minPlatformToolsVersion: "0.9.40-rev8" };`);
					const legacyBindings = new Map([[legacy.id, {
						id: legacy.id, kind: 'module' as const, definitionRevision: 1, path: legacyFile, fingerprint: fingerprint(legacyFile),
					}]]);
					for (const worker of [false, true]) {
						const { pairs: [old] } = await engine.checkTarget(e.project, senior, provider, [legacy],
							{ [legacy.id]: settings[rule.id] }, token, () => 0, undefined, undefined,
							worker ? { runId: 'rights51-legacy', bindings: legacyBindings, pool,
								dispatch: <T>(_token: typeof token, execute: () => Promise<T>) => execute() } : undefined);
						assert.equal(old.status, 'error');
						assert.equal(old.error?.code, 'ruleApiMigrationRequired');
						assert.match(old.error.message, /Обновите скрипт/u);
						assert.deepEqual(old.issues, []);
					}
				}
			}
		} finally {
			outbound.mock.restore();
			inbound.mock.restore();
			await pool.dispose();
			await e.cleanup();
		}
	});
});
