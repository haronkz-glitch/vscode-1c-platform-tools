import type { QueryPackage } from './types';

type SyntaxNode = Readonly<Record<string, unknown>>;

function pushChildren(value: object, push: (child: object, key?: string) => void, check?: () => void) {
	if (Array.isArray(value)) {
		for (const child of value) {
			check?.();
			if (child && typeof child === 'object') { push(child); }
		}
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		if (key !== 'range' && key !== 'operatorRange' && child && typeof child === 'object') { push(child, key); }
	}
}

/** Traverse the immutable syntax model, including nested queries and clauses. */
export function* querySyntaxNodes(value: unknown): Generator<SyntaxNode> {
	const pending: unknown[] = [value];
	const push = (child: object) => pending.push(child);
	const visited = new WeakSet<object>();
	while (pending.length > 0) {
		const node = pending.pop();
		if (!node || typeof node !== 'object' || visited.has(node)) { continue; }
		visited.add(node);
		const record = node as SyntaxNode;
		if (typeof record.kind === 'string') { yield record; }
		pushChildren(node, push);
	}
}

/** Shared syntax can occur both inside and outside an ON expression. */
export function* queryPackageNodes(pkg: QueryPackage, check: () => void) {
	const pending: { value: object; inCondition: boolean }[] = [{ value: pkg, inCondition: false }];
	const visited = new WeakMap<object, number>();
	while (pending.length) {
		check();
		const { value, inCondition } = pending.pop()!;
		const seen = visited.get(value) ?? 0, context = inCondition ? 2 : 1;
		if (seen & context) { continue; }
		visited.set(value, seen | context);
		const node = value as SyntaxNode;
		if (typeof node.kind === 'string') { yield { node, inCondition, first: !seen }; }
		pushChildren(value, (child, key) => {
			const condition = node.kind === 'join' ? key === 'condition' :
				node.kind === 'subquery' && key === 'query' ? false : inCondition;
			pending.push({ value: child, inCondition: condition });
		}, check);
	}
}
