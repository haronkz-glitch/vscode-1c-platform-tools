module.exports = {
	apiVersion:2, id:'task119-cache-probe', version:'1.0.0', minPlatformToolsVersion:'0.9.40-rev21',
	title:'Task 119 cache probe', description:'Compute export cache', documentation:'Cache probe', changes:'Test only',
	execution:'worker',area:'bsl',category:'style',defaultEnabled:true,defaultSeverity:'warning',sourceKinds:['bsl'],
	requires:['analyzeBslExports'],
	async check(ctx) {
		const site={key:'future',position:{line:1,character:0}};
		const result=await ctx.analyzeBslExports({requests:['Ping','Second'].map(methodName=>({
			kind:'export',receiverName:'Tool',methodName,sites:[site],
		}))});
		return [{
			message:JSON.stringify({
				exports:result.records?.map(r=>[r.state,r.sites[0].access.map(x=>[x.context,x.state])]),
			}),location:{uri:ctx.target.uri,range:{start:{line:1,character:0},end:{line:1,character:5}}},
		}];
	},
};
