'use strict';

module.exports = {
	'workers/dispatchClient': ({ before }) => {
		before("this.send({ type: 'release', operationId });", "P.op('releaseSignal', operationId);");
	},
	'workers/dispatcher': ({ replace, before }) => {
		replace("slot.current = undefined;\n\t\t\t\tdispatch();",
			"const saturated = [...slots.values()].every(worker => worker.disconnected || worker.current); slot.current = undefined; P.afterFree(current, saturated, dispatch);");
		before("P.wire('assigned', assignment, operationId);", 'P.nextAssignment(assignment);');
	},
	'workers/workerTransport': ({ before }) => {
		before('let sourceMs = 0;', 'let profileRequestId;');
		before('pending.set(requestId,', 'profileRequestId = requestId;');
		before('reads.add(read);', 'P.bindRequest(read, assignment, profileRequestId);');
		before('const result = await execute(task,', 'P.beginAssignment(assignment, msg.operationId);');
		before("dispatchPort.postMessage({ ...assignment, type: 'finishedAssignment'", "P.wire('finishedAssignment', assignment);");
	},
	'workers/dataWorker': ({ replace }) => {
		replace("const measured = msg.request.kind === 'readMetadataMembers' ||\n\t\t\t\t(msg.request.kind === 'readKnownBatch' && msg.request.items[0]?.kind === 'readMetadataMembers');", 'const measured = true;');
		replace('returned = session.request(msg.ruleId, msg.request);', 'returned = P.inRequest(msg, () => session.request(msg.ruleId, msg.request));');
	},
	'execution/targetRunner': ({ before }) => {
		before('const raw = await rule.check(Object.freeze(context));', "P.ruleStep('checkCall', ruleId);");
		before('await Promise.all(pending);', "P.ruleStep('checkResume', ruleId);");
		before('const { entries, skipped, checked,', "P.ruleStep('allResume', ruleId);");
	},
	'core/requests/knownBatch': ({ replace, before }) => {
		replace('return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));', `
			const result = new Promise<KnownReadValue>((resolve, reject) => this.pending.push({ resolve, reject }));
			P.batchItem(this, result, this.pending.length - 1);
			return result;`);
		replace("const response = await source(ruleId, { kind: 'readKnownBatch', items: this.items });", `
			const transport = source(ruleId, { kind: 'readKnownBatch', items: this.items });
			P.bindBatch(this, transport);
			const response = await transport;
			P.resume(transport, 'batchValidate');`);
		before('} catch (error) {\n\t\t\tfor (const pending', "P.resume(transport, 'batchDelivered');");
	},
	'core/requests/metadataMemberTransport': ({ replace }) => {
		replace('return source(id, request);', `const transport = source(id, request);
			const value = await transport;
			P.resume(transport, request.kind);
			return value;`);
		for (const args of ['full ? { ...request, knownNames: true } : request', '{ ...request, ...delta }']) {
			replace('const result = await send(' + args + ');',
				'const transport = send(' + args + "); const result = await transport; P.resume(transport, 'members');");
		}
	},
	'ruleApi/metadataApi': ({ replace, before }) => {
		replace("const response = await source(ruleId, { kind: 'readRoleRights'", "const transport = source(ruleId, { kind: 'readRoleRights'");
		before('return freezeSnapshot(restoreRoleRights(', "const response = await transport; P.resume(transport, 'rights');");
	},
	'ruleApi/targetQuerySemantics': ({ replace }) => {
		replace('() => source(ruleId, req).then(freezeSnapshot)', `async () => {
			const transport = source(ruleId, req);
			const result = await transport;
			P.resume(transport, req.kind);
			return freezeSnapshot(result);
		}`);
		replace('return freezeSnapshot(await (batch ? batch.add(req) : source(ruleId, req)));', `
			const transport = batch ? batch.add(req) : source(ruleId, req);
			const value = await transport;
			P.resume(transport, req.kind);
			return freezeSnapshot(value);`);
		replace('const { types } = await source(ruleId, { ...req, typesOnly: true }) as QueryTableRead;', `
			const transport = source(ruleId, { ...req, typesOnly: true });
			const { types } = await transport as QueryTableRead;
			P.resume(transport, 'queryTypes');`);
	},
	'sources/metadata/metadataReadCache': ({ before }) => {
		before('const ready = this.ready.get(key);', "P.dataStep('cacheLookup', this.ready.size);");
		before('return ready.value as T;', "P.dataStep('cacheHit');");
		before('const result = await read(active);', "P.dataStep('cacheLoad');");
		before('return value as T;', "P.dataStep('cacheReturn');");
	},
	'sources/metadata/dataReads': ({ before, replace }) => {
		replace('return run(source.token);',
			'return P.javaCall(() => run(source.token));');
		before('const child = spawn(runtime.java', "const profileSpawn = P.time();");
		before("let stdout = '', stderr = '';", "P.javaProcess('oneShotSpawn', child, profileSpawn);");
		before('sub?.dispose();', "P.javaProcess('oneShotClose', child, code);");
	},
	'sources/metadata/readLanes': ({ before }) => {
		before('this.waiting.push(job);', 'job.queuedAt = P.time();');
		before('let singleton: Result | undefined;', `for (const item of group.length ? group : [job]) {
			P.span('queue.java.' + item.kind, item.queuedAt);
		}
		if (group.length) P.dataStep('schemaBatch', group.length);`);
	},
	'../metadata/mdSparrowResident': ({ before, replace }) => {
		before('this.queue.push(job);', 'P.javaEnqueue(job, this, this.queue.at(-1) ?? this.current);');
		before('child = spawn(launch.command', 'P.javaProcess(\'spawnCall\', this);');
		before('const version = message.version', "P.javaProcess('ready', this);");
		before('if (message.closing === true)', "P.javaJob('response', job, message.exitCode);");
		before('const exit = code ?? signal ?? -1;', "P.javaProcess('close', this, code);");
		replace('this.write(message);', "this.write(message, job);");
		replace('private write(message: unknown)', 'private write(message: unknown, job?: Job)');
		before('stdin.write(', "if (job) P.javaJob('write', job);");
	}
};
