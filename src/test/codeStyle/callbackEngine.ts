import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { memberAccessIndex } from '../../features/codeStyle/analysis/bsl/memberAccesses';
import { normalizeBslMemberAccessesSelection } from '../../features/codeStyle/ruleApi/bslFlowSelection';
import { computeMemberAccesses, projectMemberAccesses } from '../../features/codeStyle/ruleApi/targetBslFlow';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import * as vscode from 'vscode';
import { CodeStyleEngine, type WorkerExecution } from '../../features/codeStyle/execution/engine';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';

// Unit fixtures use closures with counters and barriers that cannot cross a worker port.
export function callbackEngine(engine = new CodeStyleEngine(), run = runTarget) {
	const check = engine.checkTarget.bind(engine);
	engine.checkTarget = (...args) => {
		if (args[9]) { return check(...args); }
		const [, , provider, rules] = args;
		const execute: WorkerExecution['pool']['execute'] = async (task, token, forRule, source) => {
			const subscriptions: vscode.Disposable[] = [];
			const linked = (id: string) => {
				const own = forRule(id);
				if (own === token || own.isCancellationRequested) { return own; }
				const combined = new vscode.CancellationTokenSource();
				subscriptions.push(combined, own.onCancellationRequested(() => combined.cancel()),
					token.onCancellationRequested(() => combined.cancel()));
				if (token.isCancellationRequested) { combined.cancel(); }
				return combined.token;
			};
			try {
				return { pairs: await run(task, task.rules, ref => rules.find(rule => rule.id === ref.id)!, token, linked, source) };
			} finally {
				for (const sub of subscriptions) { sub.dispose(); }
			}
		};
		args[2] = Object.create(provider, { prepareWorkerBslRead: { value: undefined } });
		args[9] = {
			runId: 'unit', bindings: new Map(rules.map(({ id }) => [id, { kind: 'builtin', id, definitionRevision: 1 }])),
			pool: { execute } as WorkerExecution['pool'], dispatch: (_token, start) => start(),
		};
		return check(...args);
	};
	return engine;
}

// The callback fixture has no Compute thread. Use its actual member projection for #25 only.
export function localMemberAnalysis(ctx: RuleContext): RuleContext['bsl']['memberAccesses'] {
	return async options => {
		const selection = normalizeBslMemberAccessesSelection(options);
		const { text, uri, version } = await ctx.read();
		assert.equal(typeof text, 'string');
		const bsl = analyzeBsl({ text: text!, uri, version }, ctx.cancellation);
		if (bsl.status === 'skipped') { return bsl; }
		const facts = await computeMemberAccesses(memberAccessIndex(bsl.model, ctx.checkCancellation),
			ctx.bsl.moduleInfo(), ctx.metadata, ctx.checkCancellation);
		return projectMemberAccesses(facts, selection, ctx.checkCancellation);
	};
}

export function localMemberRule(rule: RuleDefinition): RuleDefinition {
	return { ...rule, check: ctx => rule.check({ ...ctx, bsl: { ...ctx.bsl, memberAccesses: options => {
		assert.deepEqual(options, { filter: { access: ['read'] } });
		return localMemberAnalysis(ctx)(options);
	} } }) };
}
