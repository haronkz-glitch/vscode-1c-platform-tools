// No diagnostic identifiers travel in production messages.
module.exports = {
	'workers/workerTransport': ({ before, replace }) => {
		replace('const post = (message: WorkerMessage) => port.postMessage(message);', `const post = (message: WorkerMessage) => {
			if (message.type !== 'sourceRequest' && message.type !== 'result') return port.postMessage(message);
			P.wire('send', message);
			try {
				const value = port.postMessage(message);
				P.wire('sent', message);
				return value;
			} catch (error) { P.wire('sendError', message); throw error; }
		};`);
		before('const { task, taskId } = msg;', "P.wire('execute', msg, msg.task.target.sourceKind);");
		replace("for (const read of pending.values()) { read.reject(new SourceDataError('cancelled', 'Операция отменена.')); }",
			"for (const [requestId, read] of pending) { P.wire('abandoned', assignment, null, requestId); read.reject(new SourceDataError('cancelled', 'Операция отменена.')); }");
		before('if (response.ok) { read.resolve', "P.wire('settle', response, response.ok ? 'ok' : response.error.code === 'cancelled' ? 'cancelled' : 'error');");
		before('current = undefined;\n\t\t\tfor (const', "P.wire('executionEnd', assignment);");
		before('current = undefined;\n\t\t\tclearPending();', "P.wire('executionExit', assignment, targetToken.isCancellationRequested ? 'cancelled' : null);");
		for (const [port, route] of [['port', 'host'], ['dataPort?', 'data'], ['dispatchPort?', 'dispatcher']]) {
			const listener = port + '.on';
			replace(listener + "('message', receive);", `${listener}('message', (msg: HostMessage) => {
				if (msg?.type === 'sourceResponse') P.wire('callback', msg, '${route}');
				receive(msg);
			});`);
		}
		replace("dataPort.postMessage({ ...assignment, operationId: msg.operationId!, type: 'sourceRequest',\n\t\t\t\t\t\t\trequestId, ruleId, request } satisfies Direct);", `
			const envelope = { ...assignment, operationId: msg.operationId!, type: 'sourceRequest', requestId, ruleId, request } satisfies Direct;
			P.wire('send', envelope, 'data');
			try { dataPort.postMessage(envelope); P.wire('sent', envelope, 'data'); }
			catch (error) { P.wire('sendError', envelope, 'data'); throw error; }`);
	},
	'workers/dataWorker': ({ before, replace }) => {
		before('const { operationId, taskId } = msg;', "if (msg.type === 'sourceRequest') P.wire('callback', msg, 'data');");
		before('const value = await session.request(msg.ruleId, msg.request);', "P.msg('receive', msg, 'data'); P.wire('handle', msg);");
		for (const [response, outcome] of [["...reply, ok: true, value", "'ok'"], ["...reply, ok: false, error: failure(error)", "'error'"]]) {
			replace(`port.postMessage({ ${response} } satisfies HostMessage);`, `
				const profileResponse = { ${response} } satisfies HostMessage;
				P.wire('send', profileResponse, ${outcome});
				try { port.postMessage(profileResponse); P.wire('sent', profileResponse); }
				catch (failure) { P.wire('sendError', profileResponse); throw failure; }
				P.msg('reply', profileResponse, profileResponse.ok ?
					(profileResponse.value?.kind === 'knownBatchResult' ? profileResponse.value.items.filter(item => !item.ok).map(item => item.code === 'cancelled') : []) :
					profileResponse.error.code === 'cancelled');
				if (profileResponse.ok && msg.request.kind === 'readRoleRights') P.rightsSent(msg, profileResponse.value);`);
		}
		replace('payload => dispatcher.postMessage(payload)', "payload => { dispatcher.postMessage(payload); P.op('dataPrepared', payload.operationId); }");
		before("post({ type: 'control', id, kind", "P.count('data.control.' + kind);");
		before("dispatcher.postMessage({ type: 'authorize'", "P.count('data.dispatcher.authorize');");
		before("post({ type: 'receipt'", "P.count('data.compute.receipt');");
	},
	'workers/workerPool': ({ before, replace }) => {
		replace('const post = (msg: HostMessage) => {', 'const post = (msg: HostMessage, request?) => {');
		replace('post(response);', 'post(response, msg);');
		before('if (stopping || this.unavailable)', "if (msg?.type === 'sourceRequest' || msg?.type === 'result') P.wire('callback', msg, 'host');");
		replace('try { instance.worker.postMessage(msg); } catch (error) { instance.stop(failed(error)); }', `const response = msg.type === 'sourceResponse';
			if (response) P.wire('send', msg, msg.ok ? 'ok' : msg.error.code === 'cancelled' ? 'cancelled' : 'error');
			try {
				instance.worker.postMessage(msg);
				if (response) P.wire('sent', msg);
				if (request?.request.kind === 'readRoleRights' && msg.ok) P.rightsSent(request, msg.value);
			} catch (error) {
				if (response) P.wire('sendError', msg);
				instance.stop(failed(error));
			}`);
		before('if (!ids.has(msg.ruleId)', "P.wire('handle', msg);");
		replace("if (Atomics.load(flags, 0)) { return; }\n\t\t\tif (decode)", "if (Atomics.load(flags, 0)) { P.wire('suppressed', msg, 'cancelled'); return; }\n\t\t\tif (decode)");
		replace('if (!active() || Atomics.load(flags, 0)) { return; }', `if (!active()) { P.wire('suppressed', msg, 'inactive'); return; }
				if (Atomics.load(flags, 0)) { P.wire('suppressed', msg, 'cancelled'); return; }`);
		replace('.then(() => resource.runInAsyncScope(source, undefined, msg.ruleId, msg.request))', `.then(() => {
			P.wire('sourceCall', msg);
			try {
				const value = resource.runInAsyncScope(source, undefined, msg.ruleId, msg.request);
				P.wire('sourceReturn', msg);
				return value;
			} catch (error) { P.wire('sourceThrow', msg); throw error; }
		})`);
		replace('.then(value => respond({ ...reply, ok: true, value }), (error: unknown) => {', `.then(value => {
			P.wire('sourceOutcome', msg, 'ok');
			return respond({ ...reply, ok: true, value });
		}, (error: unknown) => {
			P.wire('sourceOutcome', msg, 'error');`);
		before('if (this.observe && msg.timing)', "P.wire('restored', msg);");
		before('if (outcome) { reject(outcome); }', "P.op('workerOutcome', operationId, outcome?.code ?? 'ok');");
		before('dispatcher.send(prepared', "P.op('preparedOnHost', operationId, prepared?.target.sourceKind);");
		before('post({ ...assignment, type: \'execute\'', "P.op('directAssignment', operationId);");
	},
	'core/scanPlanner': ({ before, replace }) => {
		before("if (planId !== undefined) { this.pool!.dispatcher!", "P.step('routesSettled', null);");
		replace('if (!current(target.sourceKey)) { return []; }\n\t\t\tconst rules = rulesForTarget(target);\n\t\t\tif (rules.length === 0) { return []; }',
			`P.op('prepareStart', operationId, target.sourceKind);
			if (!current(target.sourceKey)) { P.op('prepareAbort', operationId, 'stale'); return []; }
			const rules = rulesForTarget(target);
			if (rules.length === 0) { P.op('prepareAbort', operationId, 'noRules'); return []; }`);
		replace('onHostExecution: () => { hostTargets++; }', "onHostExecution: () => { P.op('hostExecution', operationId); hostTargets++; }");
		replace(`if (!linked.isCancellationRequested && current(target.sourceKey)) {
							return checkTarget(provider, target, linked, operationId, true);
						}`, `if (linked.isCancellationRequested) { P.op('prepareAbort', operationId, 'cancelled'); return; }
						if (current(target.sourceKey)) { return checkTarget(provider, target, linked, operationId, true); }
						P.op('prepareAbort', operationId, 'stale');`);
		replace(`const executed = await executeTarget(provider, target, rules, targetToken, inputs, operationId, describedBsl);
				if (!current(target.sourceKey)) { return []; }
				return await this.commitResults(target, executed.map(pair => ({ ...pair, ticket: {
					...tickets.get(pair.ruleId)!, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies, projections: pair.projections,
				} })));`, `const executed = await executeTarget(provider, target, rules, targetToken, inputs, operationId, describedBsl);
				P.op('acceptStart', operationId);
				let acceptOutcome = 'noCommit';
				try {
					if (!current(target.sourceKey)) { return []; }
					acceptOutcome = 'error';
					const accepted = await this.commitResults(target, executed.map(pair => ({ ...pair, ticket: {
						...tickets.get(pair.ruleId)!, sourceVersion: pair.sourceVersion, dependencies: pair.dependencies, projections: pair.projections,
					} })));
					acceptOutcome = P.commitOutcome(accepted) ?? 'noCommit';
					return accepted;
				} finally { P.op('acceptEnd', operationId, acceptOutcome); }`);
	},
	'core/issueStore': ({ before, replace }) => {
		before('const results: CommitResult[] = [];', "let profileOutcome = 'noCommit';");
		replace('results.push(...this.commitGroup(entries.slice(start, end), bslBatchUriResolver(), false));', `const groupResult = this.commitGroup(entries.slice(start, end), bslBatchUriResolver(), false);
			const outcome = P.commitOutcome(groupResult);
			if (outcome === 'commit' || (profileOutcome !== 'commit' && outcome === 'cancelled')) profileOutcome = outcome;
			P.commitResult(results, profileOutcome);
			results.push(...groupResult);`);
		before('const results = entries.map', 'let profileCancelled = false;');
		before('return { ruleId: ticket.ruleId, targetKey: ticket.target.targetKey, applied, status,',
			"if (status === 'cancelled') profileCancelled = true;");
		before('if (affected.length) { this.notify(this.dependencyChanged, affected); }\n\t\treturn results;',
			"P.commitResult(results, plans.size ? 'commit' : profileCancelled ? 'cancelled' : 'noCommit');");
	},
	'core/bslProducer': ({ before, replace }) => {
		before('let interrupted = false;', 'const profileAttempt = P.attempt(scan); let profileStep = 0;');
		replace('if (!entry || entry.revoked || aborted || (entry.sequence ?? 0) !== sequence) { return; }', `if (!entry || entry.revoked || aborted || (entry.sequence ?? 0) !== sequence) {
			P.op('prepareAbort', operationId, aborted || entry?.revoked ? 'cancelled' : 'stale');
			return;
		}`);
		replace('const step = await P.wait(\'enumerate.bsl.next\', P.time(), iterator.next());', `const stepId = ++profileStep;
			P.step('nextCall', profileAttempt, stepId);
			const stepAt = P.time();
			let step;
			try {
				const pendingStep = iterator.next();
				P.step('nextReturn', profileAttempt, stepId);
				step = await P.wait('enumerate.bsl.next', stepAt, pendingStep);
			} catch (error) { P.step('nextError', profileAttempt, stepId); throw error; }
			P.step(step.done ? 'inventoryDone' : 'discovered', profileAttempt, stepId, step.done ? null : step.value.length);`);
		replace('if (!aborted) { submitBsl(scan, project, entries); }',
			'if (!aborted) { if (entries.length) { P.batch(profileAttempt, stepId, entries.length); } submitBsl(scan, project, entries); }');
		before('subscription.dispose();\n\tcancellation.dispose();', "P.step('producerDrained', profileAttempt);");
	},
	'workers/dispatchClient': ({ before, replace }) => {
		before("if (message.type === 'channelClosed')", "if (message.type === 'drain') P.step('drainCallback', message.attempt, null, message.revision);");
		replace("if (message.type === 'drain' && revision === message.revision) { end(); }",
			"if (message.type === 'drain' && revision === message.revision) { P.step('drainAccepted', attempt, null, revision); end(); }");
		before("this.send({ ...message, attempt });", "if (message.type === 'end' || message.type === 'abort') P.step(message.type === 'end' ? 'producerEnd' : 'producerAbort', attempt);");
		replace('return {\n\t\t\tget failure()', 'return P.scan(attempt, {\n\t\t\tget failure()');
		replace('this.send({ ...message, attempt });\n\t\t\t},\n\t\t};', 'this.send({ ...message, attempt });\n\t\t\t},\n\t\t});');
	},
	'workers/dispatcher': ({ before, replace }) => {
		before('let nextBsl', 'let releasedBlocker: number | undefined, blockedOperation: number | undefined, releasedOperation: number | undefined; const profileBatches = new Map<number, number>();');
		replace('function enqueue(scan: Attempt, entry: Entry)', 'function enqueue(scan: Attempt, entry: Entry, profileBatch?: number)');
		before('function enqueue(', `P.onPhaseStart(() => {
			for (const slot of slots.values()) if (!slot.disconnected && !slot.current) P.life('initial', slot.identity);
			P.step('initialDispatcher', null, null, active.size || waiting.hasWork() || prepared.hasWork() ||
				[...slots.values()].some(slot => slot.current || slot.disconnected) ? 'warmWorkPending' : 'idle');
		});`);
		before("waiting.add('bsl',", "P.op('incoming', operationId, profileBatch == null ? 'bslUpdate' : 'bsl', scan.id, profileBatch);");
		before("reply({ type: 'drain'", "P.step('drainSent', scan.id, null, scan.revision);");
		replace('const op = waiting.take(op => canAdmit(op.limit, active));', `blockedOperation = undefined;
			const op = waiting.take(op => {
				const allowed = canAdmit(op.limit, active);
				if (!allowed) blockedOperation = op.operationId;
				return allowed;
			});`);
		before('active.set(operationId, op);', `P.op('admit', operationId, op.limit);
			if (releasedBlocker === operationId) P.op('unblocked', operationId, releasedOperation);
			releasedBlocker = releasedOperation = undefined;`);
		before('slot.current = assignment;', "P.wire('assigned', assignment, operationId);");
		before('slot.port.postMessage(', "P.wire('assignmentPost', assignment);");
		replace('break;\n\t\t\t\t} catch (error) {\n\t\t\t\t\tslot.current = undefined;', `P.wire('assignmentSent', assignment);
				break;
			} catch (error) {
				P.wire('assignmentError', assignment); P.wire('free', assignment);
				slot.current = undefined;`);
		replace('if (prepared.remove(operationId)) { reply', "if (prepared.remove(operationId)) { P.op('readyCancelled', operationId); reply");
		replace("if (!rules.length || Atomics.load(state, 0)) {", "if (!rules.length || Atomics.load(state, 0)) { P.op('readyCancelled', operationId);");
		before("const scan = attempts.get(msg.attempt)!;\n\t\t\tfor (const entry of msg.entries)", `const profileBatch = (profileBatches.get(msg.attempt) ?? 0) + 1;
			profileBatches.set(msg.attempt, profileBatch);
			P.step('batchCallback', msg.attempt, profileBatch, msg.entries.length);`);
		replace('if (!entry.retained) { enqueue(scan, entry); }', 'if (!entry.retained) { enqueue(scan, entry, profileBatch); }');
		replace('if (id !== undefined) { waiting.remove(id);', "if (id !== undefined) { if (waiting.remove(id)) P.op('incomingCancelled', id);");
		replace('for (const id of scan.waiting.values()) { waiting.remove(id); }',
			"for (const id of scan.waiting.values()) { if (waiting.remove(id)) P.op('incomingCancelled', id); }");
		replace("case 'close': attempts.delete", "case 'close': profileBatches.delete(msg.attempt); attempts.delete");
		before('waiting.add(msg.kind, msg.operationId, msg);', "P.op('incoming', msg.operationId, msg.kind);");
		before('if (!op) { waiting.remove(msg.operationId); }', `if (op && blockedOperation !== undefined) { releasedBlocker = blockedOperation; releasedOperation = msg.operationId; }`);
		replace("if (!op) { waiting.remove(msg.operationId); }\n\t\t\tactive.delete(msg.operationId);",
			"if (!op && waiting.remove(msg.operationId)) P.op('incomingCancelled', msg.operationId);\n\t\t\tif (active.delete(msg.operationId)) P.op('release', msg.operationId);");
		before('prepared.add(task.target.sourceKind', "P.op('ready', msg.operationId);");
		before("prepared.add('metadata', operationId, { ...permit", "P.op('ready', operationId);");
		before("const op = active.get(operationId);\n\t\tif (op && !op.closed", "P.op('dataPayloadSeen', operationId);");
		before("op.payload = msg;", "P.op('dataPayload', operationId);");
		before('slots.set(workerInstanceId, slot);', "P.life('registered', slot.identity);");
		before('slot.disconnected = true;', "P.life('disconnected', slot.identity);");
		before('slots.delete(msg.workerInstanceId);', "if (slot) { P.life('exit', slot.identity); if (slot.current) P.wire('free', { ...slot.identity, taskId: slot.current.taskId }, 'exit'); }");
		before('slot.current = undefined;\n\t\t\t\tdispatch();', "P.wire('free', current);");
		before('\n\tadmit();\n});', "\n\t// A release proves a dependency only for the previously blocked head admitted by this turn.");
		replace('\n\tadmit();\n});', '\n\tadmit();\n\treleasedBlocker = releasedOperation = undefined;\n});');
	}
};
