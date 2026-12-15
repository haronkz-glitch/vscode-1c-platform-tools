import { compareText } from '../identity';
import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type Issue } from '../../contracts/diagnostics';
import type {
	IssueBucketKey, IssueGrouping, IssueGroupKey, IssueTreeBranch, IssueTreeFileKey, IssueTreeFileSummary,
	IssueTreeSummary,
} from '../types';

const groupKeys = { severity: SEVERITIES, area: RULE_AREAS, category: RULE_CATEGORIES };
const groupings = ['severity', 'area', 'category'] as const;
const fileId = (projectKey: string, uri: string) => JSON.stringify([projectKey, uri]);
export type BucketChanges = Map<string, IssueBucketKey>;
type FilePair = Pick<Issue, 'projectKey' | 'ruleId' | 'targetKey'> & { readonly locationUri: string };

interface Partition {
	key: IssueBucketKey;
	issues: Issue[];
}
interface FileBucket {
	projectKey: string;
	uri: string;
	count: number;
	partitions: Set<Partition>;
}
interface RuleBucket {
	count: number;
	files: Map<string, FileBucket>;
}
interface GroupBucket {
	count: number;
	rules: Map<string, RuleBucket>;
}

/** Partitions reference the Store's current issues. Each view counts the same partitions. */
export class IssueIndex {
	private readonly byPair = new Map<string, Map<string, Partition>>();
	private readonly groups: Record<IssueGrouping, Map<IssueGroupKey, GroupBucket>> = {
		severity: new Map(), area: new Map(), category: new Map(),
	};
	private total = 0;

	add(pairId: string, issues: readonly Issue[], changes: BucketChanges, uris: ReadonlyMap<string, string>): void {
		if (!issues.length) { this.remove(pairId, changes); return; }
		const previous = this.byPair.get(pairId);
		const partitions = new Map<string, Partition>();
		const matched = new Map<string, number>();
		let partition: Partition | undefined;
		let id = '';
		for (const issue of issues) {
			const { projectKey, ruleId, area, category, severity } = issue;
			const uri = uris.get(issue.location.uri)!;
			if (!partition || partition.key.projectKey !== projectKey || partition.key.ruleId !== ruleId ||
				partition.key.uri !== uri || partition.key.area !== area || partition.key.category !== category ||
				partition.key.severity !== severity) {
				id = JSON.stringify([projectKey, ruleId, uri, area, category, severity]);
				partition = partitions.get(id);
				if (!partition) {
					partition = previous?.get(id) ?? { key: { projectKey, ruleId, uri, area, category, severity }, issues: [] };
					partitions.set(id, partition);
				}
			}
			if (partition === previous?.get(id)) {
				const offset = matched.get(id) ?? 0;
				if (partition.issues[offset] === issue) { matched.set(id, offset + 1); continue; }
				partition = { key: partition.key, issues: partition.issues.slice(0, offset) };
				partitions.set(id, partition);
			}
			partition.issues.push(issue);
		}
		if (previous) {
			this.move(pairId);
			for (const [id, old] of previous) {
				const next = partitions.get(id);
				if (next === old) {
					const size = matched.get(id)!;
					if (size === old.issues.length) { continue; }
					partitions.set(id, { key: old.key, issues: old.issues.slice(0, size) });
				} else if (next && old.issues.length === next.issues.length) {
					old.issues = next.issues;
					changes.set(id, { ...old.key });
					partitions.set(id, old);
					continue;
				}
				this.update(id, old, false, changes);
			}
		}
		this.byPair.set(pairId, partitions);
		for (const [id, part] of partitions) {
			if (previous?.get(id) !== part) { this.update(id, part, true, changes); }
		}
	}

	include(pairId: string, changes: BucketChanges): void {
		for (const [id, { key }] of this.byPair.get(pairId) ?? []) { changes.set(id, { ...key }); }
	}

	/** A replacement used to remove the rule only when this pair was its last contribution. */
	move(pairId: string): void {
		const partitions = this.byPair.get(pairId);
		if (!partitions) { return; }
		for (const grouping of groupings) {
			const contributions = new Map<RuleBucket, { rules: Map<string, RuleBucket>; id: string; count: number }>();
			for (const { key, issues } of partitions.values()) {
				const rules = this.groups[grouping].get(key[grouping])!.rules;
				if (rules.size <= 1) { continue; }
				const rule = rules.get(key.ruleId)!;
				const item = contributions.get(rule);
				if (item) { item.count += issues.length; }
				else { contributions.set(rule, { rules, id: key.ruleId, count: issues.length }); }
			}
			for (const [rule, { rules, id, count }] of contributions) {
				if (rule.count === count) { rules.delete(id); rules.set(id, rule); }
			}
		}
	}

	remove(pairId: string, changes: BucketChanges): void {
		const partitions = this.byPair.get(pairId);
		if (!partitions) { return; }
		this.byPair.delete(pairId);
		for (const [id, part] of partitions) { this.update(id, part, false, changes); }
	}

	private update(id: string, partition: Partition, add: boolean, changes: BucketChanges): void {
		const { key } = partition;
		changes.set(id, { ...key });
		const delta = (add ? 1 : -1) * partition.issues.length;
		this.total += delta;
		const fileKey = fileId(key.projectKey, key.uri);
		for (const grouping of groupings) {
			const groups = this.groups[grouping];
			let group = groups.get(key[grouping]);
			if (!group) { group = { count: 0, rules: new Map() }; groups.set(key[grouping], group); }
			let rule = group.rules.get(key.ruleId);
			if (!rule) { rule = { count: 0, files: new Map() }; group.rules.set(key.ruleId, rule); }
			let file = rule.files.get(fileKey);
			if (!file) {
				file = { count: 0, projectKey: key.projectKey, uri: key.uri, partitions: new Set() };
				rule.files.set(fileKey, file);
			}
			group.count += delta;
			rule.count += delta;
			file.count += delta;
			if (add) { file.partitions.add(partition); }
			else { file.partitions.delete(partition); }
			if (!file.count) { rule.files.delete(fileKey); }
			if (!rule.count) { group.rules.delete(key.ruleId); }
			if (!group.count) { groups.delete(key[grouping]); }
		}
	}

	summary(grouping: IssueGrouping): IssueTreeSummary {
		return { total: this.total, groups: groupKeys[grouping].map(key => {
			const group = this.groups[grouping].get(key);
			return { key, count: group?.count ?? 0, rules: group ?
				Array.from(group.rules, ([ruleId, rule]) => ({ ruleId, count: rule.count })) : [] };
		}) };
	}

	private rule({ grouping, groupKey, ruleId }: IssueTreeBranch): RuleBucket | undefined {
		// Only keys from this grouping are ever populated.
		return this.groups[grouping].get(groupKey)?.rules.get(ruleId);
	}

	private fileBucket(key: IssueTreeFileKey): FileBucket | undefined {
		return this.rule(key)?.files.get(fileId(key.projectKey, key.uri));
	}

	files(branch: IssueTreeBranch): IssueTreeFileSummary[] {
		const rule = this.rule(branch);
		if (!rule) { return []; }
		const { grouping, groupKey, ruleId } = branch;
		return Array.from(rule.files.values(), ({ projectKey, uri, count }) => ({ grouping, groupKey, ruleId, projectKey, uri, count }))
			.sort((a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.uri, b.uri));
	}

	file(key: IssueTreeFileKey): IssueTreeFileSummary | undefined {
		const { grouping, groupKey, ruleId, projectKey, uri } = key;
		const file = this.fileBucket(key);
		return file && { grouping, groupKey, ruleId, projectKey, uri, count: file.count };
	}

	*filePairs(key: IssueTreeFileKey): Iterable<FilePair> {
		const file = this.fileBucket(key);
		if (!file) { return; }
		for (const { issues } of file.partitions) {
			// Each partition is populated by one pair and contains at least one issue.
			const { projectKey, ruleId, targetKey, location } = issues[0];
			yield { projectKey, ruleId, targetKey, locationUri: location.uri };
		}
	}

	/** Only IssueStore receives these references and copies them before returning them to callers. */
	issues(key: IssueTreeFileKey): Issue[] {
		const file = this.fileBucket(key);
		if (!file) { return []; }
		const issues: Issue[] = [];
		for (const partition of file.partitions) {
			for (const issue of partition.issues) { issues.push(issue); }
		}
		return issues.sort((a, b) => {
			const x = a.location.range, y = b.location.range;
			return x.start.line - y.start.line || x.start.character - y.start.character ||
				x.end.line - y.end.line || x.end.character - y.end.character || compareText(a.id, b.id);
		});
	}

	clear(): void {
		this.byPair.clear();
		for (const grouping of groupings) { this.groups[grouping].clear(); }
		this.total = 0;
	}
}
