// @ts-check
'use strict';

/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalPath} Path */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalExpr} Expr */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalLiteral} Literal */
/** @typedef {import('../docs/code-style-authoring/code-style').BslSimpleAssign} Assign */
/** @typedef {import('../docs/code-style-authoring/code-style').BslLocalPatternFact} Fact */
/** @typedef {Extract<Fact,{kind:'foreach'}>} ForEach */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue} Issue */
/** @typedef {import('../docs/code-style-authoring/code-style').RangeDto} Range */
/** @typedef {(prefix: string, range: Range, message: string) => void} Emit */

/** @param {string} name */
const lower = name => name.toLowerCase();
/** @param {string} name */
const quote = name => '"' + name.replaceAll('"','""') + '"';
/** @param {Path} a @param {Path} b */
const same = (a,b) => a.bindingKey === b.bindingKey;
/** @param {string} name */
const isAdd = name => ['добавить','add'].includes(lower(name));
/** @param {Path} a @param {Path} b */
const distinct = (a,b) => !same(a,b) && !!a.proof?.allocationKey && !!b.proof?.allocationKey && a.proof.allocationKey !== b.proof.allocationKey;

/** @param {Extract<Fact,{kind:'assignmentRun'}>} record @param {Emit} emit @param {() => void} check */
function fillProperties(record,emit,check) {
	/** @type {{first:Assign,last:Assign,source:Path,target:Path,keys:Map<string,string>}|undefined} */
	let run;
	function flush() {
		if (run && run.keys.size >= 3) {
			const command = `ЗаполнитьЗначенияСвойств(${run.target.root}, ${run.source.root}, ${quote([...run.keys.values()].join(','))})`;
			const message = command.length <= 360 ? `Замените последовательные присваивания на ${command}. Копируйте только перечисленные свойства.`
				: `Используйте ЗаполнитьЗначенияСвойств для копирования из ${run.source.root} в ${run.target.root}. Передайте третьим параметром только ${run.keys.size} полей из выделенного блока, в исходном порядке.`;
			emit('fillProperties',{ start:run.first.range.start, end:run.last.range.end },message);
		}
		run = undefined;
	}
	/** @param {Path} p */
	const member = p => p.member && p.proof?.memberKnown && ['structure','valueTableRow'].includes(p.proof.objectKind ?? '')
		&& (p.proof.objectKind !== 'valueTableRow' || !!p.proof.ownerKey);
	for (const item of record.assignments) {
		check(); const {target,value} = item;
		if (value.kind !== 'path' || !member(target) || !member(value) || lower(target.member ?? '') !== lower(value.member ?? '')
			|| !distinct(target,value) || target.proof?.ownerKey && target.proof.ownerKey === value.proof?.ownerKey) { flush(); continue; }
		const key = lower(target.member ?? '');
		if (run && (!same(run.target,target) || !same(run.source,value) || run.target.proof?.allocationKey !== target.proof?.allocationKey
			|| run.source.proof?.allocationKey !== value.proof?.allocationKey)) { flush(); }
		if (run?.keys.has(key)) { flush(); continue; }
		run ??= {first:item,last:item,source:value,target,keys:new Map()};
		run.last = item; run.keys.set(key,target.member ?? '');
	}
	flush();
}

/** @param {ForEach} fact @param {Path} result */
function freshArray(fact,result) {
	const op = fact.before;
	return !result.member && result.proof?.objectKind === 'array' && op && !op.target.member && same(op.target,result)
		&& op.target.proof?.objectKind === 'array' && op.target.proof.allocationKey === result.proof.allocationKey
		&& op.value.kind === 'constructor' && op.value.objectKind === 'array' && !op.value.arguments.length
		&& distinct(result,fact.collection) && !same(result,fact.iterator);
}

/** @param {ForEach} fact @param {Expr} path @returns {path is Path & {member:string}} */
function column(fact,path) {
	return path.kind === 'path' && !!path.member && same(path,fact.iterator) && path.proof?.objectKind === 'valueTableRow'
		&& path.proof.memberKnown === true && !!path.proof.ownerKey && path.proof.ownerKey === fact.collection.proof?.allocationKey;
}

/** @param {ForEach} fact @param {Expr} condition @returns {{field:string,value:Literal}[]|undefined} */
function findFilters(fact,condition) {
	const queue = [condition], seen = new Set();
	/** @type {{field:string,value:Literal}[]} */ const result = [];
	while (queue.length) {
		const e = queue.shift();
		if (e?.kind === 'and') {
			if (queue.length + result.length + e.items.length > 3) { return; }
			queue.unshift(...e.items); continue;
		}
		if (e?.kind !== 'compare' || e.operator !== '=') { return; }
		const col = e.left.kind === 'literal' ? e.right : e.left, literal = col === e.right ? e.left : e.right;
		if (!column(fact,col) || literal.kind !== 'literal' || !['number','boolean'].includes(literal.scalarKind)
			|| col.proof?.columnTyping !== 'scalar' || col.proof.scalarKind !== literal.scalarKind || seen.has(lower(col.member))) { return; }
		seen.add(lower(col.member)); result.push({field:col.member,value:literal});
		if (result.length > 3) { return; }
	}
	if (result.length) { return result; }
}

/** @typedef {{checkFillPropertyValues:{type:'boolean',default:true},checkUnloadColumn:{type:'boolean',default:true},checkFillColumnValues:{type:'boolean',default:true},checkFindRows:{type:'boolean',default:true}}} Options */

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<Options>} */
module.exports = {
	apiVersion:3, id:'prefer-platform-methods', version:'1.1.1', minPlatformToolsVersion:'0.9.40-rev19', execution:'worker',
	area:'bsl', category:'style', sourceKinds:['bsl'], defaultEnabled:true, defaultSeverity:'information', showSuccessBadge:false,
	title:'Использование штатных методов платформы',
	description:'Рекомендует четыре штатных метода 1С вместо ручных блоков, если локальный анализ подтвердил эквивалентность.',
	changes:'1.1.1 — правило использует bsl.flow API 3.',
	requires:['bsl.flow','checkCancellation'],
	options:{
		checkFillPropertyValues:{type:'boolean',default:true,title:'Копирование одноимённых свойств'},
		checkUnloadColumn:{type:'boolean',default:true,title:'Выгрузка значений колонки в массив'},
		checkFillColumnValues:{type:'boolean',default:true,title:'Заполнение колонки одинаковым значением'},
		checkFindRows:{type:'boolean',default:true,title:'Отбор строк таблицы по точным равенствам'},
	},
	references:[
		{title:'Стандарт №448: копирование строк между таблицами',url:'https://its.1c.ru/db/content/v8std/src/400/300/i8100448.htm'},
		{title:'Стандарт №452: поиск в коллекциях',url:'https://its.1c.ru/db/content/v8std/src/400/300/i8100452.htm'},
	],
	documentation:'Только доказанные локальные структуры, строки и таблицы значений. Неизвестные типы и границы пропускаются. БСП не требуется. Автоматической замены нет.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext<Options>} ctx */
	async check(ctx) {
		const options = ctx.settings.options;
		const fill = options.checkFillPropertyValues !== false, unload = options.checkUnloadColumn !== false;
		const set = options.checkFillColumnValues !== false, find = options.checkFindRows !== false;
		if (!fill && !unload && !set && !find) { return []; }
		/** @type {import('../docs/code-style-authoring/code-style').LocalPatternKind[]} */ const kinds = [];
		/** @type {import('../docs/code-style-authoring/code-style').LocalOperationKind[]} */ const operationKinds = [];
		if (fill) { kinds.push('assignmentRun'); }
		if (set || unload || find) { kinds.push('foreach'); }
		if (fill || set) { operationKinds.push('assign'); }
		if (unload) { operationKinds.push('call'); }
		if (find) { operationKinds.push('if'); }
		ctx.checkCancellation();
		const reply = await ctx.bsl.flow({section:'localPatterns',filter:{kinds,operationKinds,
			...(!fill && !set && {methodNames:['Добавить','Add']})}});
		ctx.checkCancellation();
		if (reply.status === 'skipped') { return {status:'skipped'}; }
		if (reply.section !== 'localPatterns') { return []; }
		/** @type {Issue[]} */ const issues = [];
		const shadow = fill && reply.localNames.some(name => ['заполнитьзначениясвойств','fillpropertyvalues'].includes(lower(name)));
		for (const fact of reply.records) {
			ctx.checkCancellation();
			/** @type {Emit} */ const emit = (prefix,range,message) => {
				issues.push({message,location:{uri:reply.uri,range},anchor:`platformMethod:${prefix}:${fact.methodKey}:${range.start.line}:${range.start.character}`});
			};
			if (fact.kind === 'assignmentRun' && fill && !shadow) { fillProperties(fact,emit,()=>ctx.checkCancellation()); continue; }
			if (fact.kind !== 'foreach' || fact.collection.proof?.objectKind !== 'valueTable' || !fact.collection.proof.allocationKey
				|| same(fact.collection,fact.iterator) || fact.operations.length !== 1
				|| fact.usesAfter.find(use => use.bindingKey === fact.iterator.bindingKey)?.count !== 0) { continue; }
			const [op] = fact.operations, table = fact.collection.root;
			if (unload && op.kind === 'call' && isAdd(op.expression.name) && op.expression.arguments.length === 1) {
				const [arg] = op.expression.arguments, result = op.expression.receiver;
				if (column(fact,arg) && freshArray(fact,result)) {
					emit('unloadColumn',fact.range,`Замените создание массива и этот цикл на ${result.root} = ${table}.ВыгрузитьКолонку(${quote(arg.member)}).`);
				}
			} else if (set && op.kind === 'assign' && op.value.kind === 'literal' && column(fact,op.target)) {
				const proof = op.target.proof;
				if (proof?.columnTyping === 'untyped' || proof?.columnTyping === 'scalar' && proof.scalarKind === op.value.scalarKind) {
					emit('fillColumn',fact.range,`Замените цикл на ${table}.ЗаполнитьЗначения(${op.value.text}, ${quote(op.target.member)}).`);
				}
			} else if (find && op.kind === 'if' && !op.else && op.then.length === 1) {
				const add = op.then[0];
				if (add.kind !== 'call' || !isAdd(add.expression.name) || add.expression.arguments.length !== 1) { continue; }
				const {receiver:result} = add.expression, [arg] = add.expression.arguments;
				if (arg.kind !== 'path' || arg.member || !same(arg,fact.iterator) || !freshArray(fact,result)) { continue; }
				const use = fact.usesAfter.find(item => item.bindingKey === result.bindingKey);
				if (use?.count !== 1 || use.onlyCountRead !== true) { continue; }
				const filters = findFilters(fact,op.condition);
				if (filters) {
					emit('findRows',fact.range,`Замените создание массива и этот цикл на ${result.root} = ${table}.НайтиСтроки(Новый Структура(${quote(filters.map(item=>item.field).join(','))}, ${filters.map(item=>item.value.text).join(', ')})). После отбора используется только количество строк.`);
				}
			}
		}
		return issues;
	},
};
