import type { Dependency } from '../contracts/inputs';
import { SourceDataError } from '../core/sourceError';

export function mergeDependency(dependencies: Dependency[], item: Dependency) {
	const index = dependencies.findIndex(dep => dep.uri === item.uri);
	if (index < 0) { dependencies.push(item); return; }
	const previous = dependencies[index];
	if (previous.generation !== item.generation || previous.version !== item.version) {
		throw new SourceDataError('staleSource', 'Зависимость изменилась во время проверки.');
	}
	const usages = new Map([...previous.usages ?? [], ...item.usages ?? []].map(use => [JSON.stringify(use), use]));
	if (!previous.usages?.length || !item.usages?.length) {
		const unknown = { reason: 'all' } as const;
		usages.set(JSON.stringify(unknown), unknown);
	}
	dependencies[index] = { ...previous, ...item, usages: [...usages.values()] };
}
