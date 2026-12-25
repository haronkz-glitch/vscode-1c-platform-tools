import * as assert from 'node:assert/strict';
import { check, load, site, span } from './callLoopRuleFixture';

const rule = load('form-server-call-in-loop');
suite('Task111 №487: повтор серверного вызова из клиентской формы', () => {
	test('B1/B3: аргументы не запрашиваются; две диагностики на именах двух вызовов', async () => {
		const qualified = site({ key: 'call:7:20', receiverName: 'Pricing', calleeKind: 'commonModule', calleeName: 'Price',
			providerName: 'Pricing', transfer: 'client-to-server-no-context', argumentCount: 1,
			location: { uri: 'file:///cf/Form/Module.bsl', range: { start:{line:7,character:20},end:{line:7,character:25} } } });
		const calls = [site(), qualified];
		const { issues, selection } = await check(rule, { status:'ready', complete:true, records:calls, providers:[] });
		assert.deepEqual(selection, { resolve:'direct', filter:{ callerSides:['client'],loopKinds:['for','while'],
			transfers:['client-to-server-context','client-to-server-no-context'] } });
		assert.deepEqual(issues.map(i => [i.anchor, i.location]), calls.map(c => [c.key,c.location]));
		assert.match(issues[0].message!, /«Save».*одним вызовом/u);
		assert.match(issues[1].message!, /«Pricing.Price»/u);
	});
	test('B2/B4: отсутствие повтора, перехода, адресата или стороны даёт ноль', async () => {
		const records = [site({loop:undefined}), site({transfer:'same-side'}), site({callerSide:'server'}),
			site({callerSide:'both'}), site({callerSide:'unknown'}), site({calleeKind:'unknown'}),
			site({calleeKind:'other'}),site({transfer:'unknown'})];
		assert.deepEqual((await check(rule,{ status:'ready',complete:false,records,providers:[] })).issues,[]);
		assert.deepEqual((await check(rule,{status:'skipped',reason:'ambiguous-structure'})).issues,[]);
		const call = site({loop:{id:3,kind:'while',phase:'condition',keywordRange:span}});
		assert.equal((await check(rule,{status:'ready',complete:true,records:[call],providers:[]})).issues.length,1);
	});
});
