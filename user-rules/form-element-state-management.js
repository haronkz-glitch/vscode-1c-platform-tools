// @ts-check
'use strict';

/** @typedef {import('../docs/code-style-authoring/code-style').RuleContext} Context */
/** @typedef {import('../docs/code-style-authoring/code-style').BslPathAssignment} Assignment */
/** @typedef {import('../docs/code-style-authoring/code-style').BslPathMethod} Method */
/** @typedef {import('../docs/code-style-authoring/code-style').BslPathContext} Facts */
/** @typedef {Facts['calls'][number]} Call */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue} Issue */
/** @typedef {import('../docs/code-style-authoring/code-style').FormRecord} FormRecord */
/** @typedef {import('../docs/code-style-authoring/code-style').FormAnalysisResult} Form */
/** @typedef {import('../docs/code-style-authoring/code-style').MetadataPropertyPath} PropertyPath */
/** @typedef {{method:Method, params:Map<string,string>, writes:Map<string,Assignment[]>, escapes:Map<string,number>, aliases:Map<string,string|undefined>, calls:Call[], shadows:Set<string>, iterators:Set<string>, moduleNames:Set<string>}} State */

const centers = new Set(['управлениеформой','управлениеформойнасервере']);
const properties = ['Видимость','Доступность','ТолькоПросмотр','Visible','Enabled','ReadOnly'];
const elements = new Set(['элементы','items']);
const object = new Set(['объект','object']);
const self = new Set(['этаформа','этотобъект','thisform','thisobject']);
const unknown = '?';
const lower = (/** @type {string} */ value) => value.toLowerCase();
const listChoice = ['defaultListForm','defaultChoiceForm','auxiliaryListForm','auxiliaryChoiceForm'];
const grouped = [...listChoice,'defaultFolderChoiceForm','auxiliaryFolderChoiceForm'];
/** @type {Map<string,string[]>} */
const owners = new Map([
	['Catalog',['catalog',...grouped]], ['ChartOfCharacteristicTypes',['chartOfCharacteristicTypes',...grouped]],
	['Document',['document',...listChoice]], ['BusinessProcess',['businessProcess',...listChoice]],
	['ChartOfAccounts',['chartOfAccounts',...listChoice]], ['ChartOfCalculationTypes',['chartOfCalculationTypes',...listChoice]],
	['Enum',['enumeration',...listChoice]], ['Enumeration',['enumeration',...listChoice]],
	['ExchangePlan',['exchangePlan',...listChoice]], ['Task',['task',...listChoice]],
	['InformationRegister',['register','defaultListForm','auxiliaryListForm']], ['AccumulationRegister',['register','defaultListForm','auxiliaryListForm']],
	['AccountingRegister',['scalars','DefaultListForm','AuxiliaryListForm']], ['CalculationRegister',['scalars','DefaultListForm','AuxiliaryListForm']],
	['DocumentJournal',['documentJournal','defaultForm','auxiliaryForm']],
]);

/** @param {Context} ctx @param {Form} form */
async function formKind(ctx,form) {
	const roots=form.parts.find(p=>p.section==='rootAttributes');
	if (!roots?.mainCertain || !roots.rootsComplete) { return unknown; }
	const main=roots.records.find(r=>r.main), dynamic=(/** @type {FormRecord} */ r)=>
		r.dynamicListPresent===true || r.types?.types?.some(t=>/^(?:cfg:|v8:)?DynamicList$/iu.test(t));
	const known=(/** @type {FormRecord} */ r)=>!!r.types?.types?.length && !r.types.typeSets?.length && !r.types.typeIds?.length;
	if (main && dynamic(main)) { return 'excluded'; }
	if (main ? !known(main) : roots.records.some(r=>dynamic(r)||!known(r))) { return unknown; }
	const name=ctx.target.form?.ownerFullName;
	const fields=name && owners.get(name.split('.')[0]);
	if (name && fields) {
		const owner=await ctx.metadata.owner();
		if (owner.status!=='ready' || !owner.complete || owner.object.fullName.toLowerCase()!==name.toLowerCase() ||
			owner.object.sourceKey!==ctx.target.sourceKey || !ctx.target.name) { return unknown; }
		const [block,...roles]=fields;
		const result=await ctx.metadata.properties(owner.object,{select:/** @type {PropertyPath[]} */ (roles.map(r=>block+'.'+r))});
		if (result.status!=='ready' || result.object.fullName.toLowerCase()!==name.toLowerCase()) { return unknown; }
		const same=(/** @type {import('../docs/code-style-authoring/code-style').MetadataObjectIdentity} */ item)=>
			item.sourceKey===owner.object.sourceKey && item.targetKey===owner.object.targetKey;
		if (!same(result.object) && !result.provenance?.sources.some(same)) { return unknown; }
		const values=/** @type {Record<string,unknown>|undefined} */ (result.properties?.[block]);
		const fqn=(name+'.Form.'+ctx.target.name).toLowerCase();
		if (roles.some(r=>typeof values?.[r]==='string' && String(values[r]).toLowerCase()===fqn)) { return 'excluded'; }
		// An absent field is not a proved empty reference. Avoid guessing a non-list role.
		if (!result.complete || roles.some(r=>{
			const v=values?.[r];
			return v!==null && v!=='' && (typeof v!=='string'|| !(v.toLowerCase().startsWith(name.toLowerCase()+'.form.') &&
				/^[_\p{L}][\p{L}\p{M}\p{N}_]*$/u.test(v.slice(name.length+6)) || /^CommonForm\.[_\p{L}][\p{L}\p{M}\p{N}_]*$/iu.test(v)));
		})) { return unknown; }
	}
	return 'regular';
}

/** @param {readonly FormRecord[]} records @param {()=>void} check */
function eligibleItems(records,check) {
	/** @type {Map<string,'eligible'|'excluded'|'unknown'>} */
	const parents=new Map(), names=new Map();
	for (const row of records) {
		check();
		const parent=row.parentKey?parents.get(row.parentKey):'eligible';
		const state=parent==='excluded'?'excluded':parent==='eligible'&&row.type?'eligible':'unknown';
		const table=['table','formtable'].includes(row.type?.split(':').at(-1)?.toLowerCase()??'');
		parents.set(row.key,state==='eligible'&&table?'excluded':state);
		if (row.name) {
			const name=lower(row.name);
			names.set(name,names.has(name)?'unknown':state);
		}
	}
	return names;
}

/** @param {Method} m */
function central(m) { return m.certain && m.kind==='procedure' && centers.has(lower(m.name)) &&
	(m.parameters.length>0 || lower(m.name)==='управлениеформойнасервере' && m.side==='server' && !m.noContext); }
/** @param {State} state @param {string} root @param {number} at */
function valueOf(state,root,at) {
	if ((state.escapes.get(root)??Infinity)<at || state.iterators.has(root)) { return unknown; }
	const writes=state.writes.get(root)??[];
	if (state.method.parameters.includes(root)) {
		return writes.some(w=>w.index<at) ? unknown : state.params.get(root);
	}
	if (writes.length) {
		const w=writes[0];
		if (writes.length!==1 || state.moduleNames.has(root) || w.bodyId!==state.method.bodyId || !w.value || w.index>=at) { return unknown; }
		if (!state.aliases.has(root)) { state.aliases.set(root,resolve(state,w.value,w.index)); }
		return state.aliases.get(root);
	}
	if (state.shadows.has(root) || state.moduleNames.has(root) || state.method.noContext || !state.method.certain) { return unknown; }
	return self.has(root)?'form':elements.has(root)?'elements':unknown;
}
/** @param {State} state @param {readonly string[]} path @param {number} at */
function resolve(state,path,at) {
	let value=valueOf(state,lower(path[0]),at);
	for (const member of path.slice(1)) {
		if (value===undefined || value===unknown) { return value; }
		const key=lower(member);
		value=value==='form' && elements.has(key)?'elements':
			value==='form' && object.has(key)?'object':
			value==='elements'?'item:'+key:unknown;
	}
	return value;
}
/** @param {Map<string,State>} states @param {readonly Call[]} calls @param {()=>void} check */
function escapes(states,calls,check) {
	// A local by-reference formal is safe only if it and every formal to which it is forwarded
	// are not rebound. Unknown/external calls remain conservative. No inter-module analysis.
	/** @type {Set<string>} */
	const unsafe=new Set();
	/** @type {Map<string,string[]>} */
	const reverse=new Map();
	const key=(/** @type {State} */ state,/** @type {string} */ param)=>state.method.key+':'+param;
	for (const state of states.values()) {
		for (const p of state.method.parameters) {
			if (state.writes.has(p)||state.iterators.has(p)) { unsafe.add(key(state,p)); }
		}
	}
	for (const call of calls) {
		check();
		const caller=states.get(call.callerKey), callee=call.calleeKey && states.get(call.calleeKey);
		if (!caller) { continue; }
		for (const arg of call.arguments) {
			if (arg.byValue || arg.path?.length!==1) { continue; }
			const root=lower(arg.path[0]), formal=callee && callee.method.parameters[arg.index];
			if (!caller.method.parameters.includes(root)) { continue; }
			const from=key(caller,root);
			if (!callee || !formal) { unsafe.add(from); }
			else {
				const to=key(callee,formal), items=reverse.get(to)??[];
				items.push(from); reverse.set(to,items);
			}
		}
	}
	const pending=[...unsafe];
	for (let i=0;i<pending.length;i++) {
		for (const from of reverse.get(pending[i])??[]) {
			if (!unsafe.has(from)) { unsafe.add(from); pending.push(from); }
		}
	}
	for (const call of calls) {
		check();
		const state=states.get(call.callerKey), callee=call.calleeKey && states.get(call.calleeKey);
		if (!state) { continue; }
		for (const arg of call.arguments) {
			if (arg.byValue || arg.path?.length!==1) { continue; }
			const root=lower(arg.path[0]), formal=callee && callee.method.parameters[arg.index];
			if (!callee || !formal || unsafe.has(key(callee,formal))) {
				state.escapes.set(root,Math.min(call.end,state.escapes.get(root)??Infinity));
			}
		}
	}
}
/** @param {Facts} facts @param {()=>void} check */
function statesFor(facts,check) {
	/** @type {Map<string,State>} */
	const states=new Map();
	/** @type {Set<string>} */
	const incoming=new Set(), moduleNames=new Set(facts.moduleNames);
	for (const m of facts.methods) {
		states.set(m.key,{method:m,params:new Map(),writes:new Map(),escapes:new Map(),aliases:new Map(),calls:[],
			shadows:new Set(m.shadows),iterators:new Set(m.iterators),moduleNames:m.noContext?new Set():moduleNames});
	}
	for (const w of facts.bareAssignments) {
		check();
		const state=states.get(w.methodKey);
		if (!state) { continue; }
		const root=lower(w.target[0]), writes=state.writes.get(root)??[];
		writes.push(w);state.writes.set(root,writes);
	}
	for (const call of facts.calls) {
		states.get(call.callerKey)?.calls.push(call);
		if (call.calleeKey) { incoming.add(call.calleeKey); }
	}
	escapes(states,facts.calls,check);
	const queued=new Set(states.keys()), pending=[...states.keys()];
	for (const state of states.values()) {
		const m=state.method;
		for (const [i,name] of m.parameters.entries()) {
			if (i===0 && central(m)) { state.params.set(name,'form'); }
			else if (!incoming.has(m.key)) { state.params.set(name,unknown); }
		}
	}
	for (let i=0;i<pending.length;i++) {
		check();
		const key=pending[i], caller=states.get(key);
		queued.delete(key);
		if (!caller) { continue; }
		caller.aliases.clear();
		for (const call of caller.calls) {
			const callee=call.calleeKey && states.get(call.calleeKey);
			if (!callee) { continue; }
			const args=new Map(call.arguments.map(a=>[a.index,a]));
			for (const [index,name] of callee.method.parameters.entries()) {
				if (index===0 && central(callee.method)) { continue; }
				const argument=args.get(index), value=argument?.path && !argument.afterCall?resolve(caller,argument.path,call.index):unknown;
				if (value===undefined) { continue; }
				const before=callee.params.get(name), after=before===undefined || before===value?value:unknown;
				if (before!==after) {
					callee.params.set(name,after);callee.aliases.clear();
					if (!queued.has(callee.method.key)) { queued.add(callee.method.key);pending.push(callee.method.key); }
				}
			}
		}
	}
	return states;
}
/** @param {State} state @param {readonly Facts['uses'][number][]} uses @param {string} uri @param {Issue[]} issues */
function checkAliases(state,uses,uri,issues) {
	const m=state.method, param=m.parameters[0];
	if (!param || !central(m)) { return; }
	// The first straight-line operators may be either of the two independent extractions.
	const prefix=new Map();
	for (const records of state.writes.values()) {
		for (const w of records) {
			if (w.bodyId===m.bodyId && w.value?.length===2 && lower(w.value[0])===param &&
				(elements.has(lower(w.value[1]))||object.has(lower(w.value[1]))) && !state.moduleNames.has(lower(w.target[0])) &&
				!m.parameters.includes(lower(w.target[0]))) { prefix.set(w.ordinal,w); }
		}
	}
	const accepted=new Set(), parts=new Set();
	for (let ordinal=0;prefix.has(ordinal);ordinal++) {
		const w=prefix.get(ordinal), part=elements.has(lower(w.value[1]))?'elements':'object';
		if (!parts.has(part)) { accepted.add(w.index+2);parts.add(part); }
	}
	for (const use of uses) {
		if (lower(use.path[0])!==param || accepted.has(use.index) || valueOf(state,param,use.index)!=='form') { continue; }
		issues.push({location:{uri,range:use.range},message:'Получите «'+use.path.slice(0,2).join('.')+
			'» в локальную переменную в начале процедуры управления формой и используйте эту переменную.'});
	}
}

/** @param {readonly Assignment[]} records @param {Facts} facts @param {Form} form @param {string} uri @param {()=>void} check */
function diagnose(records,facts,form,uri,check) {
	const items=form.parts.find(p=>p.section==='items');
	const bindings=form.parts.find(p=>p.section==='bindings');
	const names=eligibleItems(items?.records??[],check);
	const states=statesFor(facts,check);
	/** @type {Issue[]} */
	const issues=[];
	let incomplete=!facts.complete || !items?.coverage.complete || !bindings?.coverage.complete;
	/** @type {Map<string,Assignment>} */
	const writers=new Map();
	for (const w of records) {
		check();
		const state=states.get(w.methodKey);
		if (!state?.method.certain) { incomplete=true;continue; }
		const receiver=resolve(state,w.target.slice(0,-1),w.index);
		if (!receiver?.startsWith('item:')) { continue; }
		const name=receiver.slice(5);
		if (!names.has(name)||names.get(name)==='unknown') { incomplete=true;continue; }
		if (names.get(name)!=='eligible') { continue; }
		if (!writers.has(w.methodKey)) { writers.set(w.methodKey,w); }
	}
	const roots=[...states.values()].filter(s=>central(s.method)).map(s=>s.method.key);
	const potentialCenter=facts.methods.some(m=>m.kind==='procedure'&&centers.has(lower(m.name)));
	const rootSet=new Set(roots), reachable=new Set(roots);
	/** @type {Map<string,string[]>} */
	const reverse=new Map();
	for (const call of facts.calls) {
		if (!call.calleeKey) { continue; }
		const incoming=reverse.get(call.calleeKey)??[];
		incoming.push(call.callerKey);reverse.set(call.calleeKey,incoming);
	}
	for (let i=0;i<roots.length;i++) {
		check();
		for (const call of states.get(roots[i])?.calls??[]) {
			if (call.calleeKey && !reachable.has(call.calleeKey)) { reachable.add(call.calleeKey);roots.push(call.calleeKey); }
		}
	}
	for (const w of records) {
		check();
		if ((!facts.complete && potentialCenter) || !writers.has(w.methodKey) || reachable.has(w.methodKey)) { continue; }
		const state=states.get(w.methodKey);
		const receiver=state && resolve(state,w.target.slice(0,-1),w.index);
		if (receiver?.startsWith('item:') && names.get(receiver.slice(5))==='eligible') {
			issues.push({location:w.location,message:'Управляйте свойством «'+w.target.at(-1)+
				'» элемента формы только в процедурах УправлениеФормой/УправлениеФормойНаСервере или их помощниках.'});
		}
	}
	// Work backwards only from actual writers. An edge entering the centre is allowed.
	const relevant=new Map([...writers].filter(([k])=>reachable.has(k)&&!rootSet.has(k)));
	const activeCenters=new Set([...writers.keys()].filter(k=>rootSet.has(k)));
	const pending=[...relevant.keys()];
	for (let i=0;i<pending.length;i++) {
		check();
		const key=pending[i];
		for (const from of reverse.get(key)??[]) {
			if (rootSet.has(from)) { activeCenters.add(from); }
			else if (reachable.has(from)&&!relevant.has(from)) {
				relevant.set(from,/** @type {Assignment} */ (relevant.get(key)));pending.push(from);
			}
		}
	}
	for (const call of facts.calls) {
		check();
		if (facts.complete && call.calleeKey && relevant.has(call.calleeKey)&&!reachable.has(call.callerKey)) {
			issues.push({location:{uri,range:call.range},message:'Вызов помощника обходит УправлениеФормой. Вызывайте центральную процедуру управления формой.'});
		}
	}
	const bound=new Set((bindings?.records??[]).filter(b=>b.status==='present').map(b=>lower(b.reference)));
	for (const [key,w] of relevant) {
		if (bound.has(lower(states.get(key)?.method.name??''))) {
			issues.push({location:w.location,message:'Помощник управления элементами формы привязан непосредственно к событию или команде. Вызывайте его через центральную процедуру.'});
		}
	}
	/** @type {Map<string,Facts['uses'][number][]>} */
	const uses=new Map();
	for (const use of facts.uses) {
		const group=uses.get(use.methodKey)??[];
		group.push(use);uses.set(use.methodKey,group);
	}
	for (const key of activeCenters) {
		const state=states.get(key);
		if (state) { checkAliases(state,uses.get(key)??[],uri,issues); }
	}
	// A bound entry and a direct assignment can point to the same source range.
	const unique=new Map(issues.map(i=>[JSON.stringify(i.location.range),i]));
	return incomplete?{issues:[...unique.values()],unchecked:[{code:'form-state-incomplete',reason:'Не все связи модуля и элементы формы подтверждены.'}]}:[...unique.values()];
}

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion:3,id:'form-element-state-management',version:'1.0.0',minPlatformToolsVersion:'0.9.40-rev25',
	execution:'worker',requires:['bsl.flow','analyzeForm','metadata.owner','metadata.properties','checkCancellation'],
	title:'Централизованное управление элементами формы',
	description:'Проверяет, что видимость, доступность и режим просмотра элементов управляемой формы устанавливаются в центральных процедурах.',
	area:'bsl',category:'style',sourceKinds:['form'],defaultEnabled:true,defaultSeverity:'warning',showSuccessBadge:false,
	changes:'1.0.0 — начальный выпуск.',
	documentation:'Устанавливайте Видимость, Доступность и ТолькоПросмотр в УправлениеФормой/УправлениеФормойНаСервере и их локальных помощниках. '
		+'Извлекайте используемые Объект и Элементы из параметра формы в начале центра. Формы списка и выбора, колонки таблиц и неподтверждённые получатели исключены.',
	/** @param {Context} ctx */
	async check(ctx) {
		const filter={memberNames:properties};
		const candidates=await ctx.bsl.flow({section:'pathAssignments',filter});
		const unchecked={issues:[],unchecked:[{code:'form-state-incomplete',reason:'Не подтверждён модуль или назначение формы.'}]};
		if (candidates.status!=='ready') { return unchecked; }
		if (!candidates.records.length) { return candidates.complete?[]:unchecked; }
		const form=await ctx.analyzeForm({select:[{section:'rootAttributes',fields:['main','types','dynamicListPresent']},{section:'items',fields:[]},
			{section:'bindings',filter:{kinds:['event','action']}}]});
		const kind=await formKind(ctx,form);
		if (kind==='excluded') { return {status:'skipped'}; }
		if (kind!=='regular') { return unchecked; }
		const detailed=await ctx.bsl.flow({section:'pathAssignments',filter,include:{context:true,prefixMembers:['Объект','Object','Элементы','Items']}});
		if (detailed.status!=='ready'||!detailed.context||!detailed.uri) { return unchecked; }
		return diagnose(detailed.records,detailed.context,form,detailed.uri,()=>ctx.checkCancellation());
	},
};
