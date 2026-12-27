// @ts-check
'use strict';

const pairs=[
	{module:'ОбщегоНазначения',single:'ЗначениеРеквизитаОбъекта',batch:'ЗначенияРеквизитовОбъекта'},
	{module:'Common',single:'ObjectAttributeValue',batch:'ObjectAttributesValues'},
];
/** @typedef {import('../docs/code-style-authoring/code-style').FlowProviderExport} Exp */
/** @typedef {import('../docs/code-style-authoring/code-style').FlowCall} Call */
/** @typedef {NonNullable<NonNullable<Call['flowArguments']>[number]['literal']>} Lit */
/** @param {Exp['availabilityGuard']} g */
const guard=g=>!g?'all':g.negated && g.symbol==='mobile-standalone-server'?'non-mobile':undefined;
/** @param {Exp} e */
function signature(e) {
	if(e.kind!=='function'||e.requiredParameterCount!==2||e.parameterCount<2||e.parameterCount>4||e.parameters?.length!==e.parameterCount){return false;}
	return e.parameters.every((p,i)=>p.index===i && (i<2?!p.defaultValue:i===2?p.defaultValue?.kind==='boolean':
		p.defaultValue?.kind==='string'||p.defaultValue?.kind==='undefined'));
}
/** @param {Call} c @param {Exp} single @param {Exp} batch */
function options(c,single,batch) {
	if(c.argumentCount<2||c.argumentCount>single.parameterCount){return;}
	const values=[];
	for(let i=2;i<single.parameterCount;i++){
		const a=c.flowArguments?.find(a=>a.index===i);let v=a?.literal;
		if(!a){
			const one=single.parameters?.[i]?.defaultValue,many=batch.parameters?.[i]?.defaultValue;
			if(!one||one.kind==='unknown'||JSON.stringify(one)!==JSON.stringify(many)){return;}v=one;
		}
		if(!v || (i===2?v.kind!=='boolean':v.kind!=='string'&&v.kind!=='undefined')){return;}values.push(v);
	}
	return JSON.stringify(values);
}

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion:3, id:"bsp-repeated-attribute-reads", version:'1.1.1', minPlatformToolsVersion:'0.9.40-rev19',
	execution:'worker', defaultEnabled:true, showSuccessBadge:false, area:'bsl',
	title:"Повторное чтение реквизитов одной ссылки через БСП",
	description:"Проверяет соседние чтения разных реквизитов одной доказанной ссылки при совместимом контракте БСП.",
	changes:'1.1.1 — правило использует bsl.calls API 3.',
	category:'performance',defaultSeverity:'warning',sourceKinds:['bsl','form'],requires:['bsl.calls','checkCancellation'],
	references:[{title:'Стандарт 1С №496',url:'https://its.1c.ru/db/content/v8std/src/300/300/i8100496.htm',points:['1']}],
	documentation:'Проверяются самостоятельные последовательные присваивания в доказанном серверном контексте вне циклов и защищённых тел Попытка. Сигнатуры обеих функций берутся из конфигурации. Права и язык должны совпасть; строка с именем предопределённого элемента не считается ссылкой. Автоматической замены нет.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const r = await ctx.bsl.calls({
			resolve: 'direct', includeSimpleConditionalExports: true, argumentIndexes: [0, 1, 2, 3],
			filter: {
				callerSides: ['server'], transfers: ['same-side'], calleeKinds: ['commonModule'],
				calleeNames: pairs.map(p => p.single), receiverNames: pairs.map(p => p.module),
			},
			providerExports: pairs.map(p => ({ receiverName: p.module, methodNames: [p.single, p.batch] })),
			flow: {
				excludeLoops: true, excludeProtectedTryBody: true,
				assignmentRun: { minLength: 2, literalStringArgumentIndex: 1, minDistinctLiteralValues: 2, referenceArgumentIndex: 0 },
			},
		});
		if (r.status !== 'ready') { return []; }
		/** @type {Map<string,{name:string;pair:typeof pairs[number];single:Exp;batch:Exp}>} */const providers=new Map();
		for(const p of r.providers){
			ctx.checkCancellation();const key=p.name.toLowerCase(),pair=pairs.find(x=>x.module.toLowerCase()===key);if(!pair){continue;}
			const one=p.exports.filter(e=>e.name.toLowerCase()===pair.single.toLowerCase()),many=p.exports.filter(e=>e.name.toLowerCase()===pair.batch.toLowerCase());
			if(one.length!==1||many.length!==1||!signature(one[0])||!signature(many[0])||one[0].parameterCount!==many[0].parameterCount||
				!guard(one[0].availabilityGuard)||guard(one[0].availabilityGuard)!==guard(many[0].availabilityGuard)){continue;}
			providers.set(key,{name:p.name,pair,single:one[0],batch:many[0]});
		}
		/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */const issues=[];
		/** @type {Call|undefined} */let first;let runKey='',last=-1,stable=false,groupOptions='',batchName='',conditional=false;
		const fields=new Map(),lhsNames=new Set();
		function flush(){
			if(first && fields.size>=2){issues.push({anchor:'bspRepeated:'+first.key,location:first.location,
				message:(conditional?'Вне мобильного автономного сервера: ':'')+'соседние вызовы читают реквизиты '+[...fields.values()].join(', ')+
				' одной ссылки. Рассмотрите '+batchName+'; сохраните параметры прав и языка и обработку пустой или битой ссылки.'});}
			first=undefined;fields.clear();lhsNames.clear();
		}
		for(const c of r.records){
			ctx.checkCancellation();const st=c.statement,ref=c.flowArguments?.find(x=>x.index===0)?.referenceIdentity;
			if(!st||!ref||ref.proof!=='known-reference'){flush();stable=false;continue;}
			const id=JSON.stringify([st.methodKey,st.bodyId,ref.key,ref.runStartOrdinal]);
			if(id!==runKey){flush();runKey=id;stable=st.ordinal===ref.runStartOrdinal;}
			else if(st.ordinal!==last+1){flush();stable=false;}
			last=st.ordinal;if(!stable){continue;}
			const p=providers.get((c.providerName??'').toLowerCase()), field=c.flowArguments?.find(x=>x.index===1)?.literal,
				lhs=st.target.name.toLowerCase(), opts=p && options(c,p.single,p.batch);
			if(!p||c.calleeKind!=='commonModule'||c.transfer!=='same-side'||c.callerSide!=='server'||c.receiverName?.toLowerCase()!==p.name.toLowerCase()||
				c.calleeName.toLowerCase()!==p.pair.single.toLowerCase()||guard(c.availabilityGuard)!==guard(p.single.availabilityGuard)||
				st.target.binding!=='local'||lhs===ref.bindingName?.toLowerCase()||field?.kind!=='string'||!/^[_\p{L}][_\p{L}\p{N}\p{M}]*$/u.test(field.value)||opts===undefined){
				flush();stable=false;continue;
			}
			if(first && (opts!==groupOptions||lhsNames.has(lhs))){flush();}
			if(!first){first=c;groupOptions=opts;batchName=p.name+'.'+p.pair.batch;conditional=!!p.single.availabilityGuard;}
			lhsNames.add(lhs);if(!fields.has(field.value.toLowerCase())){fields.set(field.value.toLowerCase(),field.value);}
		}
		flush();return issues;
	},
};
