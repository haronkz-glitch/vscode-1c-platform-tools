import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import type { BslLayoutSelection } from '../../features/codeStyle/contracts/bslLayout';
import { targetBslLayout } from '../../features/codeStyle/ruleApi/targetBslLayout';

export function layoutFixture(snapshot: Parameters<typeof analyzeBsl>[0], section?: BslLayoutSelection['section']) {
	let parsed: ReturnType<typeof analyzeBsl> | undefined;
	const layout = targetBslLayout(() => {});
	return (selection?: BslLayoutSelection) => {
		if (section && selection) { assert.equal(selection.section, section); }
		const requested = selection?.section ?? section;
		assert.ok(requested);
		return layout({ section: requested }, async () => parsed ??= analyzeBsl(snapshot, { isCancellationRequested: false }),
			async () => assert.fail('Unexpected query analysis'));
	};
}
