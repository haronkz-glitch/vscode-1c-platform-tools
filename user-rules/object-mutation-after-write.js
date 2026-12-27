// @ts-check
'use strict';

const tableMethods=['Добавить','Add','Вставить','Insert','Удалить','Delete','Очистить','Clear','Загрузить','Load','Сортировать','Sort','Сдвинуть','Move'];
const rowMethods=['Добавить','Add','Вставить','Insert'];
const standard={Catalog:/^(?:код|code|наименование|description|родитель|parent|владелец|owner|пометкаудаления|deletionmark)$/iu,
	Document:/^(?:номер|number|дата|date|пометкаудаления|deletionmark)$/iu};
/** @typedef {import('../docs/code-style-authoring/code-style').MetadataObjectIdentity} Owner */
/** @typedef {import('../docs/code-style-authoring/code-style').MetadataMember} Member */
/** @param {Owner|undefined} a @param {Owner} b */
const same=(a,b)=>a?.sourceKey===b.sourceKey && a?.targetKey===b.targetKey;
/** @param {Awaited<ReturnType<import('../docs/code-style-authoring/code-style').MetadataApi['members']>>} r @param {Owner} owner */
function selected(r,owner) {
	/** @type {Map<string,Member>} */ const out=new Map();
	if(r.status!=='ready'||r.select!=='types') { return out; }
	for(const f of r.fields) {
		const [a]=f.alternatives,m=a?.member;
		if(!f.complete||f.alternatives.length!==1||a.state!=='present'||!m||!same(m.owner,owner)||m.originObject&&!same(m.originObject,owner)) { continue; }
		out.set(f.name.toLowerCase(),m);
	}
	return out;
}

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion:3, id:"object-mutation-after-write", version:'1.1.1', minPlatformToolsVersion:'0.9.40-rev19',
	execution:'worker', defaultEnabled:true, showSuccessBadge:false, area:'bsl',
	title:"Изменение сохраняемых данных в ПриЗаписи",
	description:"Находит изменение собственных сохраняемых полей и табличных частей документа или справочника после записи.",
	changes:'1.1.1 — правило использует bsl.flow API 3.',
	category:'style',defaultSeverity:'error',sourceKinds:['bsl'],requires:['bsl.flow','metadata.owner','metadata.members','checkCancellation'],
	references:[{title:'Стандарт 1С №465',url:'https://its.1c.ru/db/content/v8std/src/200/400/i8100465.htm',points:['1']}],
	documentation:'Проверяется ПриЗаписи модуля собственного объекта справочника или документа. Связанные объекты, движения, дополнительные свойства и произвольные методы не проверяются. Окончание транзакции не предполагается.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const r=await ctx.bsl.flow({section:'mutations',filter:{methodNames:['ПриЗаписи','OnWrite'],methodCalledNames:tableMethods},rowSourceMethodNames:rowMethods});
		if(r.status!=='ready'||r.section!=='mutations') { return []; }
		const candidates=r.records.filter(f=>f.methodKind==='procedure' && !f.methodAnnotated && !f.methodExported && f.parameterCount===1 && f.requiredParameterCount===1 &&
			(f.target.rootKind==='row' ? f.target.rowOwner?.binding==='none' : f.target.binding==='none'));
		if(!candidates.length) { return []; }
		const owner=await ctx.metadata.owner();ctx.checkCancellation();
		if(owner.status!=='ready'||!owner.complete||owner.moduleKind!=='object'||(owner.object.kind!=='Document'&&owner.object.kind!=='Catalog')) { return []; }
		const obj=owner.object, p=obj.provenance;
		if(p && (p.issues.length||p.sources.length!==1||!same(p.sources[0],obj))) { return []; }
		const names=[...new Set(candidates.flatMap(({target:t})=>t.rowOwner?[t.rowOwner.name,t.rootName]:[t.rootName]))].sort();
		const typed=await ctx.metadata.members(obj,{select:'types',names});ctx.checkCancellation();
		const roots=selected(typed,obj);
		const absent=new Set(typed.status==='ready'?typed.fields.filter(f=>f.complete && f.alternatives.length && f.alternatives.every(a=>a.state==='absent')).map(f=>f.name.toLowerCase()):[]);
		/** @type {Map<Member,Set<string>>} */ const needed=new Map();
		for(const f of candidates) {
			ctx.checkCancellation();const t=f.target,tab=t.rowOwner && roots.get(t.rowOwner.name.toLowerCase());
			if(tab?.rowType && tab.kind==='table' && t.memberName) { let s=needed.get(tab);if(!s){s=new Set();needed.set(tab,s);}s.add(t.memberName); }
		}
		/** @type {Map<Member,Map<string,Member>>} */ const columns=new Map();
		for(const [t,n] of needed) { ctx.checkCancellation();columns.set(t,selected(await ctx.metadata.members(/** @type {NonNullable<Member['rowType']>} */ (t.rowType),{select:'types',names:[...n].sort()}),obj)); }
		const issues=[];
		for(const f of candidates) {
			ctx.checkCancellation();const t=f.target, m=roots.get((t.rowOwner?.name??t.rootName).toLowerCase()); if(!m){continue;}
			let field=m.name;
			if(t.rootKind==='row') {
				const alias=t.rootName.toLowerCase(), table=t.rowOwner?.name.toLowerCase();
				if (t.binding==='unknown' || alias!==table && t.binding!=='local' &&
					(!absent.has(alias)||/^(?:этотобъект|thisobject|дополнительныесвойства|additionalproperties|движения|registerrecords|обменданными|dataexchange)$/iu.test(alias))) { continue; }
				const col=columns.get(m)?.get((t.memberName??'').toLowerCase());
				if(!col||col.kind!=='tableField'||/^(?:номерстроки|linenumber)$/iu.test(col.name)||
					t.rowOwner?.sourceMethodName&&!rowMethods.some(n=>n.toLowerCase()===t.rowOwner?.sourceMethodName?.toLowerCase())){continue;}
				field+='.'+col.name;
			} else if(f.operation==='call') { if(m.kind!=='table'||!tableMethods.some(n=>n.toLowerCase()===f.methodCalled?.toLowerCase())){continue;}field+='.'+f.methodCalled+'()'; }
			else if(m.kind!=='attribute' && !(m.kind==='standardAttribute' && standard[owner.object.kind].test(m.name))) {continue;}
			const {start}=f.location.range;
			issues.push({anchor:'mutationAfterWrite:'+f.methodKey+':'+start.line+':'+start.character,location:f.location,
				message:'В ПриЗаписи изменяются сохраняемые данные «'+obj.fullName+'.'+field+'»: объект уже записан. Если изменение должно сохраняться этой операцией, выполните его в ПередЗаписью (№465, п.1).'});
		}
		return issues;
	},
};
