import * as savedRule from '../../features/codeStyle/core/ruleCatalog/savedRule';
import * as path from 'node:path';
import * as nodeModule from 'node:module';
import * as util from 'node:util';
import * as buffer from 'node:buffer';
import * as crypto from 'node:crypto';
import * as syncFs from 'node:fs';
import { loadSubject } from './loadSubject';
import * as targets from '../../features/codeStyle/contracts/targets';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import type * as validator from '../../features/codeStyle/core/ruleCatalog/validateRule';
import type * as registries from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import * as identity from '../../features/codeStyle/core/stableIdentity';
import * as modules from '../../features/codeStyle/userRules/ruleModule';
import * as sourceError from '../../features/codeStyle/core/sourceError';
import type * as workers from '../../features/codeStyle/workers/workerRules';
import type * as loaders from '../../features/codeStyle/userRules/userRuleLoader';
import * as log from '../../shared/logger';
import * as trust from '../../shared/workspaceTrust';
import type * as contracts from '../../features/codeStyle/contracts/rule';
import type * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';

type RuleContracts = Omit<typeof contracts, 'RULE_CONTEXT_METHODS'> & { RULE_CONTEXT_METHODS: readonly contracts.RuleContextMethod[] };
export function loadRuleValidator(ruleContracts: RuleContracts, ruleVersions: typeof versions) {
	return loadSubject<typeof validator>('core/ruleCatalog/validateRule.ts', {
		'../../contracts/diagnostics':diagnostics, '../../contracts/rule':ruleContracts, '../../contracts/targets':targets,
		'./savedRule': savedRule,
		'./ruleVersions':ruleVersions,
	});
}

export async function userRuleImportFixture(ruleContracts: RuleContracts, ruleVersions: typeof versions,
	registerRules: (registry: registries.RuleRegistry) => void, filename: string) {
	const validation = await loadRuleValidator(ruleContracts, ruleVersions);
	const catalog = await loadSubject<typeof registries>('core/ruleCatalog/ruleRegistry.ts', {
		'./validateRule':validation, '../stableIdentity':identity,
	});
	const fileModules = await loadSubject<typeof modules>('userRules/ruleModule.ts', {
		'node:buffer':buffer,'node:crypto':crypto,'node:fs':syncFs,'../core/ruleCatalog/validateRule':validation,
	});
	// loadSubject has an explicit-import resolver instead of require.cache; keep the real Node cleanup.
	const moduleBoundary = {...fileModules,forgetRuleModule:modules.forgetRuleModule};
	const imports = await loadSubject<typeof loaders>('userRules/userRuleLoader.ts', {
		'node:module':nodeModule,'node:path':path,'node:util':util,'./ruleModule':moduleBoundary,
		'../../../shared/logger':log,'../../../shared/workspaceTrust':trust,
	},{__filename:filename});
	const compute = await loadSubject<typeof workers>('workers/workerRules.ts', {
		'node:module':nodeModule,'../core/ruleCatalog/ruleRegistry':catalog,'../core/sourceError':sourceError,
		'../rules/registerRules':{ registerRules },'../userRules/ruleModule':moduleBoundary,
	},{__filename:filename});
	return {catalog,imports,compute,registerRules};
}
