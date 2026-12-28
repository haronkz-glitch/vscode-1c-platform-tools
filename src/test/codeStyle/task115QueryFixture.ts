import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import type { QueryPackagesSelection } from '../../features/codeStyle/contracts/query';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import type { QueryAnalysisResult } from '../../features/codeStyle/analysis/sdbl/syntax/types';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { queryPackages, queryLiteral, queryModule, rangeText, token, uri } from './queryNameFixture';
import { ruleCancellation } from './ruleCancellation';

type Options = Readonly<Record<string, string | number | boolean>>;
type Context = Pick<RuleContext, 'checkCancellation'> &
	{ sdbl: { packages(options: QueryPackagesSelection): Promise<ReturnType<typeof queryPackages>> } } &
	{ readonly settings: Pick<RuleContext['settings'], 'options'> };
export type QueryRule = Omit<RuleDefinition, 'check'> & { check(context: Context): ReturnType<RuleDefinition['check']> };

export function queryRule(id: string): QueryRule {
	return createRequire(__filename)(path.resolve(__dirname, '../../..', 'user-rules', id + '.js')) as QueryRule;
}

export async function parse115(text: string) {
	return analyzeQueries(analyzeBsl({ uri, version: '1', text }, token), token);
}

export async function ready115(text: string, count = 1, skipped = 0) {
	const result = await parse115(text);
	assert.equal(result.status, 'ready', text);
	assert.equal(result.model.packages.length, count, text);
	assert.equal(result.model.skippedPackages.length, skipped, text);
	assert.ok(Object.isFrozen(result.model.packages));
	return result;
}

function configuredOptions(rule: QueryRule, options: Options): Options {
	return { ...Object.fromEntries(Object.entries(rule.options ?? {}).map(([key, option]) => [key, option.default])), ...options };
}

export async function findings115(rule: QueryRule, result: QueryAnalysisResult, options: Options = {}, expectedCalls = 1) {
	let calls = 0;
	const checked = await rule.check({
		...ruleCancellation(token), settings: { options: configuredOptions(rule, options) },
		sdbl: { packages: async selection => { calls++; return queryPackages(result, selection); } },
	});
	assert.equal(calls, expectedCalls);
	return checked;
}

export async function checkReady115(rule: QueryRule, text: string, result: QueryAnalysisResult, expected: readonly string[], options?: Options) {
	const actual = await findings115(rule, result, options);
	assert.ok(Array.isArray(actual));
	assert.deepEqual(actual.map(i => [i.location.uri, rangeText(text, i.location.range), i.fix]),
		expected.map(s => [uri, s, undefined]), text);
	return actual;
}

export async function check115(rule: QueryRule, text: string, expected: readonly string[], options?: Options, count = 1, skipped = 0) {
	return checkReady115(rule, text, await ready115(text, count, skipped), expected, options);
}

const extractorModule = (line: string) => 'Procedure Test()\n' + line + '\nEndProcedure';

export async function checkExtractor115(rule: QueryRule, query: string, expected: readonly string[]) {
	const literal = queryLiteral(query);
	await check115(rule, extractorModule('Q = ' + literal + ' + Suffix;'), [], {}, 0);
	await check115(rule, extractorModule('Q = StrReplace(Identity(' + literal + '), "A", "B");'), [], {}, 0);
	await check115(rule, extractorModule('Q = Identity(' + literal + ') + Suffix;'), expected);
	await check115(rule, extractorModule('A = "SELECT (";\nQ = ' + literal + ';'), expected, {}, 1, 1);
}

export async function checkCommonExtractor115(rules: readonly QueryRule[]) {
	for (const [name, result, expected] of [
		['повреждённый литерал', await ready115(extractorModule('A = "SELECT (";'), 0, 1), { status: 'skipped' }],
		['пустой метод', await ready115(extractorModule(''), 0), []],
		['незакрытый метод', await parse115('Procedure Broken()'), { status: 'skipped' }],
	] as const) {
		for (const rule of rules) {
			assert.deepEqual(await findings115(rule, result), expected, rule.id + ': ' + name);
		}
	}
}

export async function query115(rule: QueryRule, query: string, expected: readonly string[], options?: Options) {
	return check115(rule, queryModule(query), expected, options);
}

export async function assertCancellation115(rule: QueryRule, result: QueryAnalysisResult, options: Options = {}) {
	const error = new Error('cancelled mid-check');
	for (const stage of [1, 2, 4]) {
		let count = 0;
		let apiCalls = 0;
		await assert.rejects(async () => rule.check({
			settings: { options: configuredOptions(rule, options) },
			sdbl: { packages: async selection => { apiCalls++; return queryPackages(result, selection); } },
			checkCancellation() { if (++count === stage) { throw error; } },
		}), e => e === error);
		assert.equal(apiCalls, stage === 1 ? 0 : 1);
	}
}
