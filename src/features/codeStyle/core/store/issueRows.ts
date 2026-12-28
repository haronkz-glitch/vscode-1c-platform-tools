import { isDeepStrictEqual } from 'node:util';
import type { Issue, IssueLocation, PositionDto } from '../../contracts/diagnostics';

const headerKeys = [
	'projectKey',
	'sourceKey',
	'targetKey',
	'ruleId',
	'sourceKind',
	'sourceVersion',
	'area',
	'category',
	'severity',
] as const;
const rareKeys = [
	'anchor',
	'profileId',
	'profileLabel',
	'relatedLocations',
	'fix',
	'propertyDifferences',
	'propertyFindings',
] as const;
type Header = Pick<Issue, (typeof headerKeys)[number]>;
type Rare = Pick<Issue, (typeof rareKeys)[number]>;
export const issueFields = [
	...headerKeys,
	'id',
	'message',
	'location',
	...rareKeys,
] as const satisfies readonly (keyof Issue)[];
type Complete<T extends never> = T;
export type IssueFieldCoverage = Complete<Exclude<keyof Issue, (typeof issueFields)[number]>>;

const own = (v: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(v, key);
const normalized = ['propertyFindings', 'propertyDifferences', 'relatedLocations', 'fix'] as const;
const keysOf = (issue: Issue) =>
	[...Object.keys(issue), ...normalized.filter((k) => !own(issue, k))] as (keyof Issue)[];
const sameKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => b[i] === v);
function equalsShape(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) {
		return true;
	}
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
		return false;
	}
	const keys = Object.keys(a);
	return (
		sameKeys(keys, Object.keys(b)) &&
		keys.every((k) => equalsShape((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
	);
}

type PackedPosition = readonly [
	uri: string,
	line: number,
	column: number,
	endLine: number,
	endColumn: number,
	order: number,
];
const charFirst = (p: PositionDto) => Object.keys(p)[0] === 'character';
const pack = ({ uri, range: { start, end } }: IssueLocation): PackedPosition => [
	uri,
	start.line,
	start.character,
	end.line,
	end.character,
	+charFirst(start) | (+charFirst(end) << 1),
];
function position(line: number, character: number, reversed: number): PositionDto {
	return reversed ? { character, line } : { line, character };
}
const unpack = ([uri, a, b, c, d, order]: PackedPosition): IssueLocation => ({
	uri,
	range: { start: position(a, b, order & 1), end: position(c, d, order & 2) },
});
type Extra = Omit<Rare, 'relatedLocations'> & { relatedLocations?: readonly PackedPosition[] };

/** One owned row. Repeated classification/shape live in its block header; no public Issue is retained. */
export class IssueRow {
	private constructor(
		readonly header: Header,
		readonly keys: readonly (keyof Issue)[],
		readonly id: string,
		readonly message: string,
		readonly point: PackedPosition,
		private readonly extra?: Extra
	) {}
	static from(issue: Issue, previous?: IssueRow): IssueRow {
		const keys = keysOf(issue);
		const header =
			previous && headerKeys.every((k) => previous.header[k] === issue[k])
				? previous.header
				: (Object.fromEntries(headerKeys.map((k) => [k, issue[k]])) as Header);
		let extra: Extra | undefined;
		for (const key of rareKeys) {
			if (issue[key] === undefined) {
				continue;
			}
			extra ??= {};
			Object.assign(extra, {
				[key]:
					key === 'relatedLocations'
						? issue.relatedLocations!.map(pack)
						: key === 'propertyFindings'
							? issue.propertyFindings!.map((v) => ({ ...v }))
							: key === 'propertyDifferences'
								? issue.propertyDifferences!.map((v) => ({ ...v }))
								: key === 'fix'
									? { ...issue.fix }
									: issue[key],
			});
		}
		return new IssueRow(
			header,
			previous && sameKeys(previous.keys, keys) ? previous.keys : keys,
			issue.id,
			issue.message,
			pack(issue.location),
			extra
		);
	}
	value<K extends keyof Issue>(key: K): Issue[K] {
		let value: unknown;
		switch (key) {
			case 'id':
				value = this.id;
				break;
			case 'message':
				value = this.message;
				break;
			case 'location':
				value = unpack(this.point);
				break;
			case 'relatedLocations':
				value = this.extra?.relatedLocations?.map(unpack);
				break;
			default:
				value = own(this.header, key) ? this.header[key as keyof Header] : this.extra?.[key as keyof Extra];
		}
		return value as Issue[K];
	}
	field<K extends keyof Issue>(key: K): Issue[K] {
		const value = this.value(key);
		return value && typeof value === 'object' && key !== 'location' && key !== 'relatedLocations'
			? structuredClone(value)
			: value;
	}
	pick<K extends keyof Issue>(fields: readonly K[]): Pick<Issue, K> {
		return Object.fromEntries(fields.filter((key) => this.keys.includes(key)).map((k) => [k, this.field(k)])) as Pick<
			Issue,
			K
		>;
	}
	full(): Issue {
		return this.pick(this.keys);
	}
	same(issue: Issue, shape: boolean) {
		const keys = keysOf(issue);
		return (
			(shape
				? sameKeys(this.keys, keys)
				: this.keys.length === keys.length && keys.every((k) => this.keys.includes(k))) &&
			keys.every((k) => {
				const equalPoint = (a: PackedPosition, b: IssueLocation) =>
					a[0] === b.uri &&
					a[1] === b.range.start.line &&
					a[2] === b.range.start.character &&
					a[3] === b.range.end.line &&
					a[4] === b.range.end.character &&
					(!shape || a[5] === (+charFirst(b.range.start) | (+charFirst(b.range.end) << 1)));
				if (k === 'location') {
					return equalPoint(this.point, issue.location);
				}
				if (k === 'relatedLocations') {
					const a = this.extra?.relatedLocations,
						b = issue.relatedLocations;
					return a === undefined
						? b === undefined
						: !!b && a.length === b.length && a.every((v, i) => equalPoint(v, b[i]));
				}
				const old = this.value(k),
					next = issue[k];
				return shape ? equalsShape(old, next) : isDeepStrictEqual(old, next);
			})
		);
	}
	get relatedUris(): readonly string[] {
		return this.extra?.relatedLocations?.map((p) => p[0]) ?? [];
	}
}

const emptyRows: readonly IssueRow[] = Object.freeze([]);
export function ownIssues(
	previous: readonly IssueRow[] | undefined,
	incoming: readonly Issue[],
	packed?: import('./contracts').PackedIssues
) {
	const length = packed?.rows.length ?? incoming.length;
	if (!length) {
		return { issues: emptyRows, logical: previous?.length !== 0 };
	}
	let changed: IssueRow[] | undefined;
	let logical = previous?.length !== length;
	for (let i = 0; i < length; i++) {
		const old = previous?.[i],
			issue = packed ? { ...packed.rows[i], ...packed.common } : incoming[i];
		if (old?.same(issue, true)) {
			changed?.push(old);
			continue;
		}
		changed ??= previous?.slice(0, i) ?? [];
		changed.push(IssueRow.from(issue, changed.at(-1)));
		logical ||= !old || !old.same(issue, false);
	}
	return { issues: changed ?? (logical ? (previous?.slice(0, length) ?? []) : previous!), logical };
}
