// @ts-check
'use strict';



/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<{minimumOperators:{type:'number',default:6}}>} */
module.exports = {
	apiVersion:3, id:"tail-if-early-return", version:'1.1.1', minPlatformToolsVersion:'0.9.40-rev19',
	execution:'worker', defaultEnabled:true, showSuccessBadge:false, area:'bsl',
	title:"Избыточный хвостовой Если",
	description:"Предлагает ранний возврат для большого завершающего Если без альтернативной ветви.",
	changes:'1.1.1 — правило использует bsl.flow API 3.',
	category:'style',defaultSeverity:'warning',sourceKinds:['bsl'],requires:['bsl.flow','checkCancellation'],
	options:{minimumOperators:{type:'number',integer:true,min:2,max:100,default:6,title:'Минимальное число операторов в блоке'}},
	references:[{title:'Соглашение Yellow-Hammer: читаемость кода',url:'https://yellow-hammer.github.io/dev-rules/layout#читаемость-кода'}],
	documentation:'Проверяются только завершающие Если в теле метода. В функции вариант предлагается только при доказанном простом исходном результате. Условие оценивается один раз. Автозамены нет.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext<{minimumOperators:{type:'number',default:6}}>} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const r=await ctx.bsl.flow({section:'controlFlow',filter:{kinds:['if'],topLevel:true}});
		/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */ const issues=[];
		if (r.status!=='ready'||r.section!=='controlFlow') { return issues; }
		const min=Number(ctx.settings.options.minimumOperators??6);
		for(const f of r.records) {
			ctx.checkCancellation();
			if(f.kind!=='if'||!f.topLevel||f.branches.length!==1||f.branches[0]!=='then'||f.bodyOperatorCount<min) { continue; }
			const fun=f.methodKind==='function';
			if(fun ? f.tail.kind!=='sole-value-return'||f.tail.valueKind==='unknown' : !['method-end','sole-bare-return'].includes(f.tail.kind)) { continue; }
			const {start}=f.keywordRange;
			issues.push({anchor:'tailIf:'+f.methodKey+':'+start.line+':'+start.character,location:{uri:r.uri,range:f.keywordRange},
				message:'В методе «'+f.methodName+'» завершающий Если содержит '+f.bodyOperatorCount+' операторов. Используйте ранний возврат при НЕ (<исходное условие>) и сохраните порядок тела.'+
				(fun?' В ложной ветви верните исходный результат функции; сохраните и конечный возврат.':'')});
		}
		return issues;
	},
};
