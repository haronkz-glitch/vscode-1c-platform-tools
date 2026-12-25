import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import type { MetadataProperties, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { unusedContextMethods, effective, token } from './helpers';
import { ruleCancellation } from './ruleCancellation';

export function typeDto(types: string[] = [], typeSets: string[] = [], typeIds?: string[]) {
	return { types, typeSets, typeIds };
}

export function ownerDto(attributes: readonly unknown[] = [], patch: Readonly<Record<string, unknown>> = {}): MetadataProperties {
	return { kind: 'document', internalName: 'Заказ', attributes, tabularSections: [], ...patch };
}

export function context(dto: MetadataProperties, targetPatch: Partial<TargetDescriptor> = {}): RuleContext {
	const target: TargetDescriptor = {
		projectKey: 'test', sourceKey: 'test-source', targetKey: 'test-target', sourceKind: 'metadata',
		format: 'designer', uri: 'file:///Documents/Order.xml', sourceRoot: '/', objectType: 'Document', ...targetPatch,
	};
	return {
		...unusedContextMethods,
		project: {} as RuleContext['project'], target, settings: effective, ...ruleCancellation(token), sourceVersion: '1',
		analyzeBsl: async () => assert.fail('Запрошен анализ BSL для метаданных'),
		analyzeBslNames: async () => assert.fail('Не запрошен анализ имён'),
		analyzeBslCalls: async () => assert.fail('Неожиданный запрос вызовов BSL'),
		analyzeBslFlow: async () => assert.fail('Неожиданный запрос BSL flow'),
		analyzeBslLayout: async () => assert.fail('Неожиданный запрос разметки BSL'),
		analyzeWords: async () => assert.fail('Не запрошен словарь'),
		analyzeQueries: async () => assert.fail('Запрошен анализ запросов для метаданных'),
		analyzeQuerySemantics: async () => assert.fail('Запрошен семантический анализ запросов для метаданных'),
		read: async () => ({ kind: 'metadata', uri: target.uri, version: '1', dto }),
		readConfiguration: async () => assert.fail('Запрошены свойства конфигурации'),
		readRelated: async () => assert.fail('Запрошен посторонний файл'),
	};
}

export async function checked(rule: RuleDefinition, input: RuleContext) {
	const result = await rule.check(input);
	assert.ok('issues' in result);
	return result;
}

export async function taskDto(format: TargetDescriptor['format']): Promise<MetadataProperties> {
	return JSON.parse(await fs.readFile(fixturePath('codeStyle', 'stored-field-types', `task.${format}.dto.json`), 'utf8'));
}
