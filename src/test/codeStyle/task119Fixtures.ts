import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyzeQueries } from '../../features/codeStyle/analysis/sdbl/analyzeQueries';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { callFacts, commonMethodSnapshot } from '../../features/codeStyle/analysis/bsl/callFacts';
import { flowIndex } from '../../features/codeStyle/analysis/bsl/flowIndex';
import { buildStatementLayout } from '../../features/codeStyle/analysis/bsl/statementLayout';
import { prospectiveCallScope } from '../../features/codeStyle/analysis/bsl/prospectiveCallScope';
import { createLocalValueFacts } from '../../features/codeStyle/analysis/bsl/localValueFacts';
import { normalizeBslExportsSelection } from '../../features/codeStyle/ruleApi/bslExportsSelection';
import { normalizeBslFlowSelection } from '../../features/codeStyle/ruleApi/bslFlowSelection';
import { emptyFlow, projectFlow } from '../../features/codeStyle/ruleApi/targetBslFlow';
import { projectBslExports } from '../../features/codeStyle/ruleApi/targetBslExports';
import type { BslCallRouteServices } from '../../features/codeStyle/ruleApi/targetBslCalls';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { BslExportsSelection } from '../../features/codeStyle/contracts/bslExports';
import type { CommonModuleFlags } from '../../features/codeStyle/analysis/bsl/types';
import { bspFixture, type ModuleFixture } from './bspRuleHelpers';
import { unusedContextMethods, token } from './helpers';

export const server = 'ОбщегоНазначения', client = server + 'Клиент', shared = client + 'Сервер';
export const messageMethod = 'СообщитьПользователю';
type ModuleFlags = CommonModuleFlags & { serverCall?:boolean; global?:boolean };
export const flags = { server:true, clientManagedApplication:false, clientOrdinaryApplication:false, externalConnection:false,
	serverCall:false, global:false } satisfies ModuleFlags;
export const clientFlags = {...flags, server:false, clientManagedApplication:true, clientOrdinaryApplication:true };
const supplied = { [server]:flags, [client]:clientFlags, [shared]:{...clientFlags,server:true} };
const uri = (name: string) => pathToFileURL(path.resolve('CommonModules',name+'.xml')).href;

export const messageExport = 'Процедура СообщитьПользователю(Знач Текст, Знач Ключ = Неопределено, Знач Поле = "", Знач ПутьКДанным = "", Отказ = Ложь) Экспорт\nКонецПроцедуры';
const collections = [
	'Procedure ДополнитьМассив(Dest, Src, Unique=False) Export\nEndProcedure',
	'Function СвернутьМассив(Val Src) Export\nEndFunction',
	'Function РазностьМассивов(Val Src, Val Excluded) Export\nEndFunction',
	'Procedure ДополнитьСтруктуру(Dest, Src, Replace=Undefined) Export\nEndProcedure',
	'Procedure ДополнитьСоответствие(Dest, Src, Replace=Undefined) Export\nEndProcedure',
	'Function СвойствоСтруктуры(Src, Name, Fallback=Undefined) Export\nEndFunction',
].join('\n');
export const providerScripts: Readonly<Record<string, string>> = { [server]:messageExport, [client]:messageExport, [shared]:collections };

export function descriptor(name: string, moduleFlags: ModuleFlags, objectUri = uri(name), sourceKey = 'base') {
	const object = {sourceKey, targetKey:name, kind:'CommonModule', name, fullName:'CommonModule.'+name, displayName:name, uri:objectUri};
	return {status:'ready' as const, complete:true, object, provenance:{scope:'sources' as const,sources:[object],issues:[]},
		properties:{kind:'CommonModule',internalName:name,commonModule:{...moduleFlags}}};
}

export function task119Context(lines: readonly string[], fixture: ModuleFixture = {name:'Caller',flags},
	options?: RuleContext['settings']['options'], setup: {
		providers?: Readonly<Record<string,string>>; providerFlags?: Readonly<Record<string,ModuleFlags>>;
		routes?: Partial<BslCallRouteServices>;
		context?: Partial<RuleContext>;
	} = {}) {
	const { context: caller, getAnalysis } = bspFixture(lines, fixture, options);
	const base = { ...caller, ...setup.context };
	const module = base.bsl.moduleInfo(), check = base.checkCancellation;
	const scripts = setup.providers ?? providerScripts, providerFlags = setup.providerFlags ?? supplied;
	const counts = { properties:0, index:0, form:0, names:0, query:0 };
	const providerNames = new Map(Object.keys(scripts).map(name=>[name.toLowerCase(),name]));
	const readFlags = setup.routes?.readCommonFlags ?? base.bsl.readCommonModuleFlags;
	let callerFlags: ReturnType<typeof readFlags> | undefined;
	const commonFlags = () => callerFlags ??= readFlags();
	const route: BslCallRouteServices = {
		uri:base.target.uri, scope:{kind:'bsl',module}, check,
		readFormContext: async () => {
			counts.form++;
			return {projection:{own:!fixture.extension,rootsComplete:true,attributes:[]},dynamic:false};
		},
		readMethods: unusedContextMethods.readRelated,
		metadata: {...unusedContextMethods.metadata, properties:async request=>{
			counts.properties++;
			assert.equal(typeof request,'string');
			const name = providerNames.get((request as string).slice('CommonModule.'.length).toLowerCase());
			return name && providerFlags[name] ? descriptor(name,providerFlags[name]) as Awaited<ReturnType<RuleContext['metadata']['properties']>>
				: {status:'skipped',reason:'Unavailable'};
		}}, ...setup.routes, readCommonFlags: commonFlags,
	};
	let index: ReturnType<typeof flowIndex> | undefined;
	const getIndex = (model: Parameters<typeof flowIndex>[0]) => index ??= flowIndex(model, buildStatementLayout(model,check),check);
	let values: ReturnType<typeof createLocalValueFacts> | undefined;
	const context: RuleContext = {
		...base,
		bsl: {
			...base.bsl,
			readCommonModuleFlags: commonFlags,
			flow: (async (selection: import('../../features/codeStyle/contracts/bslFlow').BslFlowSelection) => {
				selection = normalizeBslFlowSelection(selection);
				assert.equal(selection.section,'localPatterns');
				if (emptyFlow(selection)) { return {status:'ready',section:selection.section,uri:base.target.uri,
					sourceVersion:base.sourceVersion,records:[],localNames:[]}; }
				const bsl = getAnalysis();
				if (bsl.status !== 'ready') { return {status:'skipped',section:selection.section,reason:'incomplete'}; }
				const ix = getIndex(bsl.model);
				return projectFlow(selection,ix,()=>callFacts(bsl),route,()=> {
					if (!values) { counts.names++; values=createLocalValueFacts(ix,module.kind==='common',check); }
					return values;
				}, async () => { counts.query++; return analyzeQueries(bsl,token); });
			}) as RuleContext['bsl']['flow'],
			exports: async (selection:BslExportsSelection)=>{
				check();
				selection = normalizeBslExportsSelection(selection,check);
				if (!selection.requests.length) { return {status:'ready',records:[]}; }
				const bsl = getAnalysis();
				if (bsl.status !== 'ready') { return {status:'skipped',reason:'incomplete'}; }
				const scope = prospectiveCallScope(getIndex(bsl.model),check);
				return projectBslExports(selection,scope,{...route,module,readIndex:async file=>{
					const name = [...providerNames.values()].find(candidate=>decodeURIComponent(file).includes('/'+candidate+'/'));
					assert.ok(name,file);
					counts.index++;
					return commonMethodSnapshot(analyzeBsl({uri:file,version:'1',text:scripts[name]},token),check);
				}});
			},
		},
	};
	return { context, counts, metadata:route.metadata };
}

/** Old caller-flags scenarios use saved BSL and stand in only for provider metadata, not for caller flags. */
export async function messageProviderMetadata(format:'designer'|'edt', write:import('./helpers').Environment['write']) {
	const modules = new Map<string,{name:string;uri:string}>();
	for (const name of [server,client]) {
		const prefix=format==='edt'?'src/':'', folder=`${prefix}CommonModules/${name}`;
		const definition = await write(format==='edt'?`${folder}/${name}.mdo`:`${folder}.xml`);
		await write(`${folder}/${format==='edt'?'':'Ext/'}Module.bsl`,'\uFEFF'+messageExport);
		modules.set(('CommonModule.'+name).toLowerCase(),{name,uri:pathToFileURL(definition).href});
	}
	const read:NonNullable<import('../../features/codeStyle/contracts/sourceProvider').SourceProvider['readMetadataProperties']> =
		async (_project,target,ref)=>{
			const entry=typeof ref==='string' && modules.get(ref.toLowerCase());
			if (!entry) { return {status:'skipped',reason:'Unavailable'}; }
			return descriptor(entry.name,supplied[entry.name],entry.uri,target.sourceKey) as
				Awaited<ReturnType<RuleContext['metadata']['properties']>>;
		};
	return read;
}
