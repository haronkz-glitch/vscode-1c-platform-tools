'use strict';

module.exports = {
	'execution/targetRunner': ({ replace }) => {
		replace('analyzeBsl(snapshot, token)', "P.analysis('bsl', () => analyzeBsl(snapshot, token))");
		replace('analyzeQueries(bsl, token)', "P.analysisAsync('queries', () => analyzeQueries(bsl, token))");
		replace("P.span('rule.' + ruleId, checking)", 'P.rule(ruleId, checking, target)');
	},
	'ruleApi/targetQuerySemantics': ({ replace }) => {
		for (const args of ['model, token', 'model, token, table, type, undefined, directBindings',
			'model, token, table, type, facts ?? [], directBindings']) {
			const call = 'analyzeQuerySemantics(' + args + ')';
			replace(call, "P.analysisAsync('semantics.' + request, () => " + call + ')');
		}
	},
	'workers/dataWorker': ({ replace }) => {
		replace('reader.last = msg.requestId;', `reader.last = msg.requestId;
			const measured = msg.request.kind === 'readMetadataMembers' ||
				(msg.request.kind === 'readKnownBatch' && msg.request.items[0]?.kind === 'readMetadataMembers');`);
		replace('const value = await session.request(msg.ruleId, msg.request);', `
			if (measured) P.wire('sourceCall', msg);
			let returned;
			try { returned = session.request(msg.ruleId, msg.request); }
			catch (error) { if (measured) P.wire('sourceThrow', msg); throw error; }
			if (measured) P.wire('sourceReturn', msg);
			const value = await returned;
			if (measured) P.wire('sourceOutcome', msg, 'ok');`);
		replace('const profileResponse = { ...reply, ok: false', "if (measured) P.wire('sourceOutcome', msg, 'error'); const profileResponse = { ...reply, ok: false");
	}
};
