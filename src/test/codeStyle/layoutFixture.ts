import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import type { BslBodiesSelection, BslTokensSelection } from '../../features/codeStyle/contracts/bslLayout';
import { targetBslLayout } from '../../features/codeStyle/ruleApi/targetBslLayout';
import { targetNamingAnalysis } from '../../features/codeStyle/ruleApi/targetNamingAnalysis';

export function layoutFixture(snapshot: Parameters<typeof analyzeBsl>[0]) {
	let parsed: ReturnType<typeof analyzeBsl> | undefined;
	const analysis = () => parsed ??= analyzeBsl(snapshot, { isCancellationRequested: false });
	const check = () => {};
	const layout = targetBslLayout(check);
	const { methods } = targetNamingAnalysis(check, () => assert.fail('Unexpected variable scopes'));
	return {
		async alignment() {
			const result = analysis();
			return result.status === 'ready' ? layout.alignment(result.model) : result;
		},
		async bodies(selection: BslBodiesSelection = {}) {
			const result = analysis();
			return result.status === 'ready' ? layout.bodies(result, selection, methods, check) : result;
		},
		async tokens(selection: BslTokensSelection = {}) {
			const result = analysis();
			return result.status === 'ready' ? layout.tokens(result.model, selection, check) : result;
		},
	};
}
