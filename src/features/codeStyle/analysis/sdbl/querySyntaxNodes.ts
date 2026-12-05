/** Traverse the immutable syntax model, including nested queries and clauses. */
export function* querySyntaxNodes(value: unknown): Generator<Readonly<Record<string, unknown>>> {
	const pending: unknown[] = [value];
	while (pending.length > 0) {
		const node = pending.pop();
		if (!node || typeof node !== 'object') { continue; }
		if (Array.isArray(node)) {
			for (const child of node) { pending.push(child); }
			continue;
		}
		const record = node as Readonly<Record<string, unknown>>;
		if (typeof record.kind === 'string') { yield record; }
		for (const [key, child] of Object.entries(record)) {
			if (key !== 'range' && key !== 'operatorRange' && child && typeof child === 'object') { pending.push(child); }
		}
	}
}
