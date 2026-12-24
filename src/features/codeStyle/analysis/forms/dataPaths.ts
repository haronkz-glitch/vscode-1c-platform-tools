import type { FormDataPathFact, FormFactState, FormPathEvidence } from '../../contracts/form';
import type {
	MetadataApi,
	MetadataResolvedMemberResult,
	MetadataResolvedTypeResult,
} from '../../contracts/metadata';
import type { MetadataTypeDescription, MetadataValueType } from '../metadata/valueTypes';
import { staticName } from './bindings';
import type { FormModuleFacts } from './moduleFacts';

const specialRoots = new Set([
	'items',
	'элементы',
	'parameters',
	'параметры',
	'commands',
	'команды',
	'этаформа',
	'thisform',
]);
const localTable = (d: MetadataTypeDescription) =>
	d.types?.some((t) => /^(?:[^:]+:)?(?:ValueTable|ValueTree|ТаблицаЗначений|ДеревоЗначений)$/iu.test(t));
type Services = {
	readonly moduleFacts: () => Promise<FormModuleFacts>;
	readonly metadata: Readonly<MetadataApi>;
	readonly check: () => void;
};
/** A single consumer can reuse identical type/member prefixes. Both maps die with the current analysis. */
export function createFormTypeReads({ metadata, check }: Pick<Services, 'metadata' | 'check'>) {
	const descriptions = new Map<string, Promise<MetadataResolvedTypeResult>>();
	const members = new WeakMap<MetadataValueType, Map<string, Promise<MetadataResolvedMemberResult>>>();
	function resolveType(d: MetadataTypeDescription) {
		check();
		const key = JSON.stringify(d);
		let p = descriptions.get(key);
		if (!p) {
			p = metadata.resolveType(d);
			descriptions.set(key, p);
		}
		return p;
	}
	// Coalesce independently selected sibling paths at the same depth into the existing metadata RPC.
	type MemberJob = {
		type: MetadataValueType;
		name: string;
		resolve: (r: MetadataResolvedMemberResult) => void;
		reject: (error: unknown) => void;
	};
	let pending: MemberJob[] = [];
	function flush() {
		const batch = pending;
		pending = [];
		try {
			check();
			const jobs =
				metadata.resolveMembers?.(batch.map(({ type, name }) => ({ type, name }))) ??
				batch.map(({ type, name }) => metadata.resolveMember(type, name));
			batch.forEach(({ resolve, reject }, i) => {
				jobs[i].then(resolve, reject);
			});
		} catch (error) {
			for (const job of batch) {
				job.reject(error);
			}
		}
	}
	function resolveStep(types: readonly MetadataValueType[], name: string) {
		const key = name.toLowerCase();
		return Promise.all(
			types.map((type) => {
				let row = members.get(type);
				if (!row) {
					row = new Map();
					members.set(type, row);
				}
				let promise = row.get(key);
				if (!promise) {
					promise = new Promise<MetadataResolvedMemberResult>((resolve, reject) => {
						if (!pending.length) {
							queueMicrotask(flush);
						}
						pending.push({ type, name, resolve, reject });
					});
					row.set(key, promise);
				}
				return promise;
			}),
		);
	}
	return { resolveType, resolveStep };
}
export function createDataPathResolver(services: Services, reads = createFormTypeReads(services)) {
	const { check, moduleFacts } = services, { resolveType, resolveStep } = reads;
	return async (e: FormPathEvidence): Promise<FormDataPathFact> => {
		const result = (state: FormFactState, reason?: string, missingSegment?: string): FormDataPathFact => ({
			key: e.key,
			itemKey: e.key,
			itemName: e.itemName,
			rawPath: e.rawPath,
			state,
			...(reason && { reason }),
			...(missingSegment && { missingSegment }),
		});
		const path = e.rawPath.trim(),
			steps = path.split('.');
		if (!path || path.startsWith('~')) {
			return result('ignored');
		}
		if (!steps.every((s) => staticName.test(s)) || specialRoots.has(steps[0].toLowerCase())) {
			return result('unknown', 'Служебный или вычисляемый путь.');
		}
		const absent = async (index: number, rootMissing: boolean, ambiguous = false) => {
			if (!e.rootsClosed) {
				return result('unknown', 'Не подтверждён полный состав собственной формы.');
			}
			const m = await moduleFacts();
			check();
			return m.pathCanChange(steps[0], e.itemName, rootMissing)
				? result('unknown', 'Путь может измениться программно.')
				: result('missing', undefined, ambiguous ? undefined : steps[index]);
		};
		if (!e.rootFound) {
			return absent(0, true);
		}
		if (steps.length === 1) {
			return result('present');
		}
		if (e.dynamicList) {
			return result('unknown', 'Полный состав полей динамического списка не известен.');
		}
		if (!e.type) {
			return result('unknown', 'Тип реквизита формы не подтверждён.');
		}
		let i = 1,
			desc = e.type;
		if (e.columnFound) {
			if (steps.length === 2) {
				return result('present');
			}
			if (!e.columnType) {
				return result('unknown', 'Тип колонки не подтверждён.');
			}
			i = 2;
			desc = e.columnType;
		} else if (localTable(desc)) {
			return result('unknown', 'Состав дополнительных колонок не подтверждён.');
		}
		const root = await resolveType(desc);
		check();
		if (root.status !== 'ready') {
			return result('unknown', 'Не удалось разрешить тип реквизита.');
		}
		let possible: MetadataValueType[] = [root.type],
			uncertain = !root.type.complete;
		let earlierAbsent = false;
		for (; i < steps.length; i++) {
			check();
			const terminal = i === steps.length - 1,
				next = new Set<MetadataValueType>();
			const results = await resolveStep(possible, steps[i]);
			check();
			let found = false,
				deadBranch = false;
			for (const res of results) {
				if (res.status !== 'ready') {
					uncertain = true;
					continue;
				}
				const resolution = res.member;
				// "Not applicable" is not proof that a form-specific/platform member is absent.
				if (
					!resolution.presenceComplete ||
					resolution.unknown.length ||
					resolution.notApplicable.length ||
					!resolution.alternatives.length
				) {
					uncertain = true;
				}
				if (resolution.absent.length) {
					deadBranch = true;
				}
				for (const alt of resolution.present) {
					found = true;
					if (!terminal) {
						const m = alt.member;
						const type = m?.kind === 'table' ? m.rowType : m?.type;
						if (!type?.complete) {
							uncertain = true;
						}
						if (type) {
							next.add(type);
						}
					}
				}
			}
			if (terminal && found) {
				return result('present');
			}
			if (!found || !next.size) {
				return !uncertain && deadBranch
					? absent(i, false, earlierAbsent)
					: result('unknown', 'Не все варианты пути разрешены.');
			}
			earlierAbsent ||= deadBranch;
			possible = [...next];
		}
		return result('unknown', 'Тип конечного поля не подтверждён.');
	};
}
