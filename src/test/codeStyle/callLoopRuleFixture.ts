import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callFacts, commonMethodIndex } from '../../features/codeStyle/analysis/bsl/callFacts';
import { normalizeBslCallsSelection } from '../../features/codeStyle/ruleApi/bslCallsSelection';
import { projectBslCalls, type BslCallRouteServices } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { MetadataApi } from '../../features/codeStyle/contracts/metadata';
import { rangeText } from './queryNameFixture';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import type { BslCallFact, BslCallsResult, BslCallsSelection } from '../../features/codeStyle/contracts/bslCalls';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';

export const span = { start: { line: 3, character: 12 }, end: { line: 3, character: 16 } };
export const load = (id: string): RuleDefinition => require(fixturePath('..', '..', '..', 'user-rules', id + '.js'));
export const site = (extra: Partial<BslCallFact> = {}): BslCallFact => ({
	key: 'call:3:12', callerMethod: 'Click', callerSide: 'client', calleeName: 'Save', callee: { kind: 'word', text: 'Save', range: span, codeIndex: 0 }, calleeKind: 'formMethod',
	transfer: 'client-to-server-context', argumentCount: 0,
	location: { uri: 'file:///cf/Forms/Form/Ext/Form/Module.bsl', range: span },
	loop: { id: 1, kind: 'for', phase: 'body', keywordRange: span }, ...extra,
});
export async function check(rule: RuleDefinition, answer: BslCallsResult) {
	const calls: BslCallsSelection[] = [];
	const output = await rule.check({ checkCancellation: () => {}, bsl: { calls: async (q: BslCallsSelection) => {
		calls.push(q); return answer;
	} } } as unknown as RuleContext);
	assert.equal(calls.length, 1, 'каждое правило делает только одну адресную выборку');
	assert.ok(Array.isArray(output));
	return { issues: output, selection: calls[0] };
}

/** The rule selects its own facts; route detection and function signatures come from actual BSL. */
export function moduleProjection(text: string,
	settings: { scope?: BslCallRouteServices['scope']; provider?: { name:string; body:string; serverCall:boolean } } = {}) {
	const { provider } = settings, uri = 'file:///fixture/Module.bsl', cancel = () => {};
	const analyze = (source: string) => analyzeBsl({uri,version:'1',text:source},{isCancellationRequested:false});
	const facts = callFacts(analyze(text),cancel);
	const providerFlags = {server:true,serverCall:provider?.serverCall,clientManagedApplication:false,
		clientOrdinaryApplication:true,externalConnection:true,global:false};
	const metadata = { properties:async (ref: string) => {
		if (!provider || ref.toLowerCase() !== ('commonmodule.' + provider.name.toLowerCase())) {
			throw new Error('Unexpected metadata read: ' + ref);
		}
		return {status:'ready',complete:true,
			object:{sourceKey:'cf',targetKey:ref,kind:'CommonModule',name:provider.name,displayName:provider.name,fullName:ref,
				uri:pathToFileURL(path.resolve('fixture','CommonModules',provider.name + '.xml')).href},
			properties:{kind:'CommonModule',internalName:provider.name,commonModule:providerFlags}};
	} } as unknown as MetadataApi;
	return async (selection: BslCallsSelection) =>
		projectBslCalls(normalizeBslCallsSelection(selection),facts,{uri,scope:settings.scope ?? {kind:'form',own:true},metadata,
			readFormContext:async () => ({projection:{own:true,attributes:[],rootsComplete:true},dynamic:false}),
			readCommonFlags:async () => ({server:true,clientManagedApplication:false,clientOrdinaryApplication:false,externalConnection:false}),
			readMethods:async () => provider ? commonMethodIndex(analyze(provider.body),cancel) : undefined,
			check:cancel});
}

export async function checkModule(rule: RuleDefinition, text: string, settings: Parameters<typeof moduleProjection>[1] = {}) {
	const result = await rule.check({checkCancellation:() => {},bsl:{calls:moduleProjection(text,settings)}} as unknown as RuleContext);
	assert.ok(Array.isArray(result));
	return result.map(issue=>({anchor:issue.anchor as string, source:rangeText(text,issue.location.range), message:issue.message as string}));
}
