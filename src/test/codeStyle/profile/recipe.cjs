const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const issue80 = 'issue80-8w12';
function parameters(recipe, mode) {
	assert(recipe === undefined || (recipe === issue80 && mode === 'detailed'), 'Unknown or unavailable profile recipe');
	return recipe === issue80 ? { workers: 8, window: 12 } : { workers: 4, window: 8 };
}

function windowPlugin(root, window) {
	const file = path.join(root, 'src/features/codeStyle/core/settings.ts');
	let loaded = false;
	const plugin = { name: 'profile-window', setup(build) {
		build.onLoad({ filter: /settings\.ts$/ }, ({ path: filename }) => {
			if (filename !== path.normalize(file)) return;
			let contents = fs.readFileSync(filename, 'utf8');
			for (const [old, value] of [['maxConcurrency > 8', 'maxConcurrency > ' + window], ['1..8', '1..' + window]]) {
				assert.equal(contents.split(old).length, 2, 'Diagnostic window anchor: ' + old);
				contents = contents.replace(old, value);
			}
			loaded = true;
			return { contents, loader: 'ts' };
		});
	} };
	return { plugin, verify() { assert(loaded, 'Diagnostic settings module missing'); } };
}

const control = {
	status: 'partial', targets: 18891, pairs: { count: 168430, sha256: '051ace23c74497cdd22bb1afe90fd1b4a72856e615c396ac0ef67ad94150eb52' },
	issues: { count: 574522, sha256: '05df49a20190c295316d67c2051d9c7b231d25d342dd1861ea6e6f69f3c77741' }
};
function compare(result, baseline) {
	return {
		status: result.status === baseline.status,
		targets: result.targets === baseline.targets,
		pairs: result.pairs.count === baseline.pairs.count,
		issues: result.issues.count === baseline.issues.count,
		pairsSha256: result.pairs.sha256 === baseline.pairs.sha256,
		issuesSha256: result.issues.sha256 === baseline.issues.sha256
	};
}
function compareIssue80(data) {
	return {
		warmup: compare(data.result, data.warmup),
		issue80: compare(data.result, control),
		rules: data.rulesSha256 === 'd4ad88638df2600fc9e6ad124e084819cc8bb27a1869ac68be29584b93546ae4',
		settings: data.settingsSha256 === '08931ecb54e01f74dfa08c0bdd197e4c82046c94fb304b9798fb3b180d2b6257',
		corpusSnapshot: data.snapshot80 === true ? 'operator-confirmed' : 'unconfirmed'
	};
}

module.exports = { issue80, parameters, windowPlugin, compareIssue80 };
