import * as assert from 'node:assert/strict';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { RuleCheckResult } from '../../features/codeStyle/contracts/diagnostics';
import type { EffectiveRoleRight } from '../../features/codeStyle/core/metadata/roleRights';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';

export function assertDeletionManifest(script: RuleDefinition, file: string) {
	assert.equal(exportedRule(script, file).execution, 'worker', script.id);
	assert.deepEqual([script.version, script.minPlatformToolsVersion], ['1.2.0', '0.9.40-rev23'], script.id);
	assert.deepEqual(script.requires, ['metadata.roleRights', 'checkCancellation'], script.id);
	assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled, script.sourceKinds],
		['rights', 'security', 'error', true, ['metadata']], script.id);
	for (const objectType of ['Role', 'Catalog']) {
		const target = { sourceKind: 'metadata', objectType } as RuleContext['target'];
		const expected = objectType === 'Role', label = script.id + ': ' + objectType;
		assert.equal(script.supportsMetadataObjectType!(objectType), expected, label);
		assert.equal(script.supportsTarget!(target), expected, label);
		assert.equal(script.supportsTarget!({ ...target, isSourceRoot: true }), false, label + ' root');
		assert.equal(script.supportsTarget!({ ...target, sourceKind: 'bsl' }), false, label + ' BSL');
	}
}

const location = { uri: 'file:///Rights.xml', range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } } };
type FixtureRow = Pick<EffectiveRoleRight, 'name' | 'key' | 'value'> & Partial<EffectiveRoleRight>;
const incompleteSource = { key: 'role-rights-source-unverified', reason: 'Состав неполный' };
export function deletionRows(name: string, incomplete = false): FixtureRow[] {
	return [
		{ name, displayName: 'Справочник.' + name, key: 'a', value: true, origin: 'explicit', restricted: true, location: structuredClone(location) },
		{ name: 'Склады', displayName: 'Справочник.Склады', key: 'b', location: structuredClone(location), ...(incomplete
			? { value: 'unknown' as const, origin: 'unknown' as const, code: incompleteSource.key, reason: incompleteSource.reason } : { value: true as const, origin: 'default' as const }) },
		{ name: 'Заказы', key: 'c', value: false },
		{ name: 'Цены', key: 'd', value: 'unknown' },
	];
}

export function deletionSnapshot(right: string, roleName: string, incomplete: boolean, selected: () => Iterable<FixtureRow>) {
	return new Proxy({
		status: 'ready', roleName, incomplete: incomplete ? { ...incompleteSource } : undefined,
		effectiveRights(name: string) {
			assert.equal(name, right);
			return selected();
		},
	}, { get(target, key) {
		assert.ok(key === 'then' || Object.hasOwn(target, key), right + ': чтение исходных данных ' + String(key));
		return Reflect.get(target, key);
	} });
}

export async function runSingleDeletion(script: RuleDefinition, right: string, name: string | undefined,
	options: Record<string, string>, expectedReads: number, read: () => unknown, checkCancellation = () => {}) {
	let reads = 0;
	try {
		return await script.check({
			target: { name }, settings: { options }, checkCancellation,
			metadata: { roleRights: async (...args: unknown[]) => {
				reads++;
				assert.deepEqual(args, [{ names: [right] }]);
				return read();
			} },
		} as unknown as RuleContext);
	} finally { assert.equal(reads, expectedReads, right); }
}

export function checkedDeletion(result: RuleCheckResult, incomplete: boolean, unknown: string[]) {
	assert.ok('issues' in result);
	assert.deepEqual(result.unverifiedPropertyKeys, unknown);
	assert.deepEqual(result.unchecked, [
		...(incomplete ? [{ code: incompleteSource.key, reason: incompleteSource.reason }] : []),
		...(unknown.length ? [{ code: 'role-right-unknown', reason: 'Не подтверждено действующее право.', propertyKeys: unknown }] : []),
	]);
	return result.issues;
}

export async function assertSingleDeletion(
	check: (selected: FixtureRow[], incomplete: boolean) => Promise<RuleCheckResult>,
	name: string, explicit: RegExp, defaultOrigin: RegExp,
) {
	const full = checkedDeletion(await check(deletionRows(name), false), false, ['d']);
	assert.deepEqual(full.map(issue => [issue.anchor, issue.location]), [['a', location], ['b', location]]);
	const fullMessage = full[0].message;
	assert.match(fullMessage, explicit);
	assert.match(full[1].message, defaultOrigin);
	const partial = checkedDeletion(await check(deletionRows(name, true), true), true, ['d']);
	assert.deepEqual(partial.map(issue => [issue.anchor, issue.location]), [['a', location]]);
	assert.equal(partial[0].message, fullMessage);
	for (const incomplete of [false, true]) {
		assert.deepEqual(await check([], incomplete), { issues: [], unverifiedPropertyKeys: [],
			unchecked: incomplete ? [{ code: incompleteSource.key, reason: incompleteSource.reason }] : [] });
	}
}
