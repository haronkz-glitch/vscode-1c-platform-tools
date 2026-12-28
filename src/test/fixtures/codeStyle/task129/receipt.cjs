'use strict';
const { workerData, MessagePort, BroadcastChannel } = require('node:worker_threads');
if (workerData?.role === 'data') {
	const fs = require('node:fs/promises'), path = require('node:path');
	const owner = file => /[\\/]ExchangePlans[\\/]Sync\.xml$/i.test(file ?? '');
	const receipts = [];
	let reads = 0;
	const write = fs.writeFile;
	fs.writeFile = function (file, bytes, ...rest) {
		if (typeof file === 'string' && path.basename(file) === 'params.json' && typeof bytes === 'string') {
			const params = JSON.parse(bytes);
			if (params.op === 'cf-md-object-get' && owner(params.objectXml)) { reads++; }
		}
		return write.call(this, file, bytes, ...rest);
	};
	const send = MessagePort.prototype.postMessage;
	MessagePort.prototype.postMessage = function (message, ...rest) {
		const result = send.call(this, message, ...rest); // Same original Data → Store port, never relayed via Host.
		if (message?.type === 'receipt' && message.storeGeneration !== undefined) {
			for (const { usage, dependencies } of message.receipt.proofs) {
				if (usage.ruleId === 'read-attributes-by-reference') {
					for (const d of dependencies.filter(d => owner(d.uri))) {
						receipts.push([message.receipt.targetKey, d.generation, d.version, usage.status]);
					}
				}
			}
		}
		return result;
	};
	const tap = new BroadcastChannel('code-style-A1-' + process.pid);
	tap.onmessage = ({ data }) => { if (data === 'snapshot') { tap.postMessage({ receipts, reads }); } };
	tap.unref();
}
require('../../../../../out/codeStyle/worker.js');
