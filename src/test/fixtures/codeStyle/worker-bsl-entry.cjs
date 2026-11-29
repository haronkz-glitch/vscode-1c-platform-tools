const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { TextDecoder } = require('node:util');
const { parentPort, threadId } = require('node:worker_threads');

let file;
let counters;
let holdRead;
let probingText = false;
parentPort.on('message', msg => {
	if (msg.type !== 'execute') { return; }
	file = msg.task.bslInput?.fsPath;
	counters = msg.task.probe && new Int32Array(msg.task.probe);
	holdRead = msg.task.holdRead;
	probingText = false;
	globalThis.bslProbe = { counters };
	if (counters) { Atomics.store(counters, 2, threadId); }
});

function withOffset(actual) {
	const padded = Buffer.alloc(actual.length + 2, 0x11);
	actual.copy(padded, 1);
	probingText = true;
	return padded.subarray(1, -1);
}

function verifyBarrier(outcome) {
	if (outcome === 'timed-out') { throw new Error('Read barrier timed out'); }
}

const readFileSync = fs.readFileSync;
fs.readFileSync = function (requested, ...args) {
	if (requested !== file || !counters) { return readFileSync.call(this, requested, ...args); }
	Atomics.add(counters, 0, 1);
	if (holdRead) { verifyBarrier(Atomics.wait(counters, 3, 0, 10_000)); }
	return withOffset(readFileSync.call(this, requested, ...args));
};

const readFile = fsp.readFile;
fsp.readFile = async function (requested, ...args) {
	if (requested !== file || !counters) { return readFile.call(this, requested, ...args); }
	Atomics.add(counters, 0, 1);
	if (holdRead) { verifyBarrier(await Atomics.waitAsync(counters, 3, 0, 10_000).value); }
	return withOffset(await readFile.call(this, requested, ...args));
};

const decode = TextDecoder.prototype.decode;
TextDecoder.prototype.decode = function (input, ...args) {
	if (probingText && this.fatal && this.encoding === 'utf-8' && !this.ignoreBOM) {
		Atomics.add(counters, 1, 1);
	}
	return decode.call(this, input, ...args);
};

require(process.env.CODE_STYLE_NODE_TEST_WORKER ?? '../../../../out/codeStyle/worker.js');
