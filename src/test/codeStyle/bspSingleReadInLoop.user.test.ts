import * as assert from 'node:assert/strict';
import type { BslCallFact, BslExportFact } from '../../features/codeStyle/contracts/bslCalls';
import { check, checkModule, load, site, span } from './callLoopRuleFixture';

const rule = load('bsp-single-read-in-loop');
const attr = ['ОбщегоНазначения','ЗначениеРеквизитаОбъекта','ЗначениеРеквизитаОбъектов'];
const english = ['Common','ObjectAttributeValue','ObjectsAttributeValue'];
const contact = ['УправлениеКонтактнойИнформацией','КонтактнаяИнформацияОбъекта','КонтактнаяИнформацияОбъектов'];
const contactsEn = ['ContactsManager','ObjectContactInformation','ObjectsContactInformation'];

function declarations(names: string[], count: number, min: number): BslExportFact[] {
	return names.slice(1).map(name => ({name,kind:'function',parameterCount:count,requiredParameterCount:min}));
}
function read(names: string[], patch: Partial<BslCallFact> = {}) {
	return site({callerMethod:'Update',callerSide:'server',transfer:'same-side',calleeKind:'commonModule',providerName:names[0],
		receiverName:names[0],calleeName:names[1],argumentCount:2,
		arguments:[{index:0,range:span},{index:1,range:span,literalString:'Имя_Поле2'}],...patch});
}
async function inspect(names: string[], decls: BslExportFact[], records: BslCallFact[]) {
	return check(rule,{status:'ready',complete:true,records,providers:[{name:names[0],exports:decls}]});
}

suite('Task111 №436: узкая рекомендация пакетного чтения', () => {
	test('C1/C5: совместимые поколения БСП с двумя, тремя и четырьмя параметрами; границы отбора',async () => {
		for (const names of [attr, english]) {
			for (const n of [2,3,4]) {
				const c = read(names,{receiverName:names[0].toUpperCase(), calleeName:names[1].toLowerCase(),argumentCount:n});
				const {issues,selection} = await inspect(names,declarations(names,n,2),[c]);
				assert.equal(issues.length,1);
				assert.deepEqual([issues[0].anchor,issues[0].location],[c.key,c.location]);
				assert.ok(issues[0].message?.includes(names[0]+'.'+names[2]));
				assert.match(issues[0].message!,/Если читаемые данные не меняются/u);
				assert.deepEqual(selection.argumentIndexes,[0,1]);
				assert.deepEqual(selection.filter?.receiverNames,[attr[0],english[0],contact[0],contactsEn[0]]);
				assert.deepEqual(selection.filter?.calleeNames,[attr[1],english[1],contact[1],contactsEn[1]]);
				assert.deepEqual(selection.providerExports?.find(p=>p.receiverName===names[0])?.methodNames,names.slice(1));
			}
		}
	});
	test('C2: контактный метод требует 4/4 min1; пакетный результат не заменяет скаляр',async () => {
		for (const names of [contact,contactsEn]) {
			const options: Partial<BslCallFact> = {arguments:[{index:0,range:span}]};
			for (const n of [1,4]) {
				const {issues} = await inspect(names,declarations(names,4,1),[read(names,{...options,argumentCount:n})]);
				assert.equal(issues.length,1);
				assert.match(issues[0].message!,/сгруппируйте.*даты и представления/u);
			}
			for (const [n, min] of [[3,1],[4,2],[5,1]]) {
				assert.deepEqual((await inspect(names,declarations(names,n,min),[read(names)])).issues,[]);
			}
		}
	});
	test('C3: лишние/пропущенные позиции, строка вместо ссылки и неподтверждённое имя реквизита',async () => {
		const arg0 = { index:0,range:span }, arg1 = { index:1,range:span };
		const records = [read(attr,{argumentCount:5}),read(attr,{arguments:[{...arg1,literalString:'БИН'}]}),
			read(attr,{arguments:[{...arg0,literalString:'Catalog.Predefined'},{...arg1,literalString:'Name'}]}),
			...['','Address.Street','Имя поля','2БИН','БИН '].map(literalString=>read(attr,{arguments:[arg0,{...arg1,literalString}]})),
			read(attr,{arguments:[arg0,arg1]}),read(attr,{arguments:[arg0]})];
		assert.deepEqual((await inspect(attr,declarations(attr,4,2),records)).issues,[]);
	});
	test('C3/C4: только проверенная пара функций одного реального provider и одной локализации',async () => {
		const [one,many] = declarations(english,3,2);
		for (const decls of [[],[one],[many],[one,{...many,kind:'procedure' as const}],
			[one,{...many,parameterCount:4}],[one,{...many,requiredParameterCount:1}],
			[one,{...many,name:attr[2]}],declarations(english,5,2)]) {
			assert.deepEqual((await inspect(english,decls,[read(english)])).issues,[]);
		}
		const records = [read(english,{receiverName:attr[0]}),read(english,{providerName:'Other'}),
			read(english,{calleeName:attr[1]}),read(english,{calleeName:english[2]}),read(english,{calleeName:'Execute'}),
			read(english,{providerName:undefined}),read(english,{calleeKind:'unknown'}),read(english,{loop:undefined}),
			read(english,{callerSide:'both'}),read(english,{callerSide:'unknown'}),read(english,{callerSide:'client'}),
			read(english,{transfer:'client-to-server-no-context'})];
		assert.deepEqual((await inspect(english,[one,many],records)).issues,[]);
		assert.deepEqual((await check(rule,{status:'skipped',reason:'not-applicable'})).issues,[]);
	});
});

suite('Task111 №436: реальные тексты вызывающего и поставщика', () => {
	const server = {kind:'bsl',module:{kind:'common',name:'Caller',isBase:true}} as const;
	const body = (line: string) => 'Procedure Update()\nFor Each Counterparty In Counterparties Do\n'
		+ line + '\nEndDo;\nEndProcedure';
	const declaration = (name:string,params:string) => 'Function '+name+'('+params+') Export\nReturn Undefined;\nEndFunction';
	test('C1/C3/C4: пример БИН, звенья/переменные/вне цикла/дубликаты и условные экспорты',async () => {
		const name = attr[0], single = attr[1], plural = attr[2], params = 'Val Ref, Field, Allowed=False';
		const one = declaration(single,params), many = declaration(plural,params);
		const provider = {name,body:one+'\n'+many,serverCall:false};
		const line = 'БИН = '+name+'.'+single+'(Counterparty, "БИН");';
		assert.deepEqual((await checkModule(rule,body(line),{scope:server,provider})).map(i=>i.source),[single]);
		assert.equal((await checkModule(rule,body(line.replace('"БИН"','"И\u0306дентификатор"')),{scope:server,provider})).length,1);
		const zero = 'Map = '+name+'.'+plural+'(Counterparties, "БИН");\nFor Each Row In Counterparties Do\nValue = Map.Get(Row);\nEndDo;';
		assert.deepEqual(await checkModule(rule,'Procedure Update()\n'+zero+'\nEndProcedure',{scope:server,provider}),[]);
		for (const lines of [line.replace('"БИН"','Field'),line.replace('"БИН"','"Поле.БИН"'),
			line.replace('Counterparty,','"Predefined.Ref",'),line.replace(name,name+'.Proxy'),
			line+'\n'+name+' = New Structure;',line.replace(single,plural)]) {
			assert.deepEqual(await checkModule(rule,body(lines),{scope:server,provider}),[]);
		}
		for (const batchDef of ['',many+'\n'+many,'#If Server Then\n'+many+'\n#EndIf',many.replace(' Export','')]) {
			assert.deepEqual(await checkModule(rule,body(line),{scope:server,provider:{...provider,body:one+'\n'+batchDef}}),[]);
		}
	});
	test('C2: пакет контактов имеет другой результат, четыре позиции принимаются без требования литерала вида', async () => {
		const [name,single,many] = contactsEn;
		const provider = {name,serverCall:false,body:declaration(single,'Owner, Kind=Undefined, DateOf=Undefined, AsText=True')+'\n'
			+declaration(many,'Owners, Types=Undefined, Kinds=Undefined, DateOf=Undefined')};
		const issues = await checkModule(rule,body('X = '+name+'.'+single+'(Counterparty, Kind, DateOf, False);'),{scope:server,provider});
		assert.deepEqual(issues.map(i=>i.source),[single]);
		assert.match(issues[0].message,/сгруппируйте.*даты и представления/u);
	});
});
