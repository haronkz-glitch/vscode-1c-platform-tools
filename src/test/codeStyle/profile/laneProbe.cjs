// #95 cold-only measurements: these hooks exist solely in bench bundles.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

function plugin() {
	const patches = {
		'readLanes.ts': [
			['const MAX_READ_LANES = 2;', "const MAX_READ_LANES = Number(process.env.PROFILE_JAVA_LANES);"],
			['const closed = new Promise<void>', 'L95.observe(child); const closed = new Promise<void>']
		],
		'dataReads.ts': [['observe(child);', 'observe(child); L95.begin(child);']],
		'mdSparrowResident.ts': [
			['this.write(message);', 'L95.begin(this.child); this.write(message);'],
			['if (message.closing === true)', 'L95.end(child); if (message.closing === true)']
		]
	};
	const seen = new Set();
	return { plugin: { name: 'data-java-lanes', setup(build) {
		build.onLoad({ filter: /[\\/](?:features[\\/]metadata[\\/]mdSparrowResident|features[\\/]codeStyle[\\/]sources[\\/]metadata[\\/](?:dataReads|readLanes))\.ts$/ }, ({ path: file }) => {
			const name = path.basename(file);
			let code = fs.readFileSync(file, 'utf8');
			for (const [needle, replacement] of patches[name]) {
				assert.equal(code.split(needle).length, 2, 'Stale #95 measurement anchor: ' + name + ': ' + needle);
				code = code.replace(needle, replacement);
			}
			seen.add(name);
			return { contents: 'const L95 = require(' + JSON.stringify(__filename) + ').counters();\n' + code, loader: 'ts' };
		});
	} }, verify() { assert.deepEqual([...seen].sort(), Object.keys(patches).sort()); } };
}

let state;
function counters() {
	if (state) { return state; }
	const live = new Set(), active = new Set();
	let physicalPeak = 0, activePeak = 0;
	const dir = process.env.PROFILE_DIR;
	const record = () => fs.writeFileSync(path.join(dir, 'java-peaks.json'), JSON.stringify({ physicalPeak, activePeak }));
	const end = child => active.delete(child);
	return state = {
		observe(child) {
			if (!child.pid) { return; }
			live.add(child);
			const marker = path.join(dir, 'java-live', String(child.pid));
			fs.writeFileSync(marker, '');
			if (live.size > physicalPeak) { physicalPeak = live.size; record(); }
			child.once('close', () => { live.delete(child); end(child); fs.unlinkSync(marker); });
		},
		begin(child) {
			if (!live.has(child)) { return; } // Never include the upstream panel's residents.
			active.add(child);
			if (active.size > activePeak) { activePeak = active.size; record(); }
		}, end
	};
}

function startSampling(dir) {
	fs.mkdirSync(path.join(dir, 'java-live'));
	if (process.platform !== 'win32') { return async () => {}; }
	const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-File',path.join(__dirname,'laneMemory.ps1'),dir],
		{ windowsHide: true, stdio: 'ignore' });
	const done = new Promise(resolve => { child.once('close', resolve); child.once('error', resolve); });
	return async () => {
		fs.writeFileSync(path.join(dir,'java-sampler.stop'), '');
		await done;
	};
}

function attachStats(dir, limit) {
	const file = path.join(dir,'scan.json'), metrics = JSON.parse(fs.readFileSync(file));
	const peaks = JSON.parse(fs.readFileSync(path.join(dir,'java-peaks.json')));
	assert(peaks.activePeak > 0 && peaks.activePeak <= peaks.physicalPeak && peaks.physicalPeak <= limit, 'Invalid Data Java peaks');
	const memory = path.join(dir,'java-memory.json');
	metrics.java = { ...peaks, memory: fs.existsSync(memory) ? JSON.parse(fs.readFileSync(memory,'utf8').replace(/^\uFEFF/,'')) : null };
	fs.writeFileSync(file, JSON.stringify(metrics));
}
module.exports = { plugin, counters, startSampling, attachStats };
