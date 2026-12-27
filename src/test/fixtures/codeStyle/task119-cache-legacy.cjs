const settings = require('./task119-cache-probe.cjs');
module.exports = {
	...settings,id:'task119-cache-legacy',requires:['analyzeBslCalls'],
	async check(ctx) {
		const result=await ctx.analyzeBslCalls({resolve:'direct',
			filter:{callerSides:['server'],calleeKinds:['commonModule'],transfers:['same-side'],receiverNames:['Tool'],calleeNames:['Ping']},
			providerExports:[{receiverName:'Tool',methodNames:['Ping','Second']}]});
		return [{
			message:JSON.stringify(result.providers?.[0]?.exports.map(r=>r.name)),
			location:{uri:ctx.target.uri,range:{start:{line:1,character:0},end:{line:1,character:5}}},
		}];
	},
};
