import * as path from 'node:path';
import { sameOrUnder } from '../../../../shared/projectLayout';
import { excludedDirectory, filePath } from '../../sources/project/sourcePaths';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';

function ownerOf(sources: readonly SourceRef[]): (file: string) => string | undefined {
	const sorted = [...sources].sort((a, b) => b.root.length - a.root.length);
	return file => sorted.find(source => sameOrUnder(file, source.root))?.key;
}

export interface LayoutFacts {
	readonly rebound: ReadonlySet<string>;
	readonly project?: ProjectRef;
	readonly previous?: readonly SourceRef[];
	readonly current?: readonly SourceRef[];
	readonly directories?: ReadonlySet<string>;
}

export function layoutOwnership(facts?: LayoutFacts) {
	const previousOwner = ownerOf(facts?.previous ?? []);
	const currentOwner = ownerOf(facts?.current ?? []);
	const project = facts?.project;
	const owns = (file: string, key: string | undefined): boolean => key !== undefined &&
		!project?.excludedRoots.some(root => sameOrUnder(file, root)) && currentOwner(file) === key;
	return (target: TargetDescriptor, dependencies: readonly string[]) => {
		if (facts?.rebound.has(target.sourceKey)) { return false; }
		if (!project) { return true; }
		const file = filePath(target.uri)!;
		return owns(file, target.sourceKey) &&
			((target.sourceKind !== 'bsl' && target.sourceKind !== 'form') || !excludedDirectory(project.root, path.dirname(file), facts!.directories!)) &&
			dependencies.every(uri => {
				const dependency = filePath(uri)!;
				return owns(dependency, previousOwner(dependency));
			});
	};
}
