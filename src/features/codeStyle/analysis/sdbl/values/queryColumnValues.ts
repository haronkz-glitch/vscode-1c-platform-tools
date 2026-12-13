import { incompleteType, unionTypes } from '../../metadata/resolveTypes';
import { commonColumnType, queryNullType, unknownQueryType } from './queryFieldPath';
import { columnAt } from './queryColumnIndex';
import type { QueryColumnDetail, QueryColumns } from '../resolution/sourceResolutionTypes';
import type { QueryColumnFact } from './queryValueFacts';

type ReadColumn = () => Promise<QueryColumnFact | undefined>;

/** Values of projected columns remain lazy across subqueries and temporary table states. */
export class QueryColumnValues {
	private readonly readers = new WeakMap<QueryColumnDetail, ReadColumn>();
	private readonly pending = new WeakMap<QueryColumnDetail, ReturnType<ReadColumn>>();

	defer(column: QueryColumnDetail, read: ReadColumn): void {
		this.readers.set(column, read);
	}

	read(column: QueryColumnDetail): ReturnType<ReadColumn> {
		if (column.valueType) { return Promise.resolve(column); }
		let pending = this.pending.get(column);
		if (!pending) {
			pending = this.readers.get(column)?.() ?? Promise.resolve(undefined);
			this.pending.set(column, pending);
		}
		return pending;
	}
}

export function mergeQueryColumnTypes(columns: QueryColumns, others: readonly QueryColumns[], append = false,
	values?: QueryColumnValues): QueryColumns {
	if (!others.length || !columns.details) { return columns; }
	return {
		...columns,
		details: columns.details.map(column => {
			const { position, type, valueType, ...detail } = column;
			if (position === undefined) { return column; }
			const branches = others.map(other => columnAt(other, position));
			const common = commonColumnType([type, ...branches.map(branch => branch?.type)]);
			const merged = { ...detail, position, ...(common !== undefined && { type: common }),
				...(valueType && mergeValues([column, ...branches], append)) };
			if (!valueType && values) {
				values.defer(merged, async () => ({ name: merged.name,
					...mergeValues(await Promise.all([column, ...branches].map(branch => branch && values.read(branch))), append) }));
			}
			return merged;
		}),
	};
}

function mergeValues(columns: readonly (QueryColumnFact | undefined)[], append: boolean): Pick<QueryColumnFact, 'valueType' | 'origins'> {
	const types = columns.map(column => column?.valueType ?? unknownQueryType);
	const first = types[0];
	const compatible = append ? types.every(type => type.alternatives.every(value => first.alternatives.some(other => other.key === value.key))) :
		new Set(types.flatMap(type => type.alternatives.filter(value => value.kind === 'primitive').map(value => value.key))).size <= 1 &&
		types.every(type => type.alternatives.every(value => ['reference', 'primitive', 'null', 'undefined'].includes(value.kind)));
	const different = types.some(type => type.alternatives.length !== first.alternatives.length ||
		type.alternatives.some(value => !first.alternatives.some(other => other.key === value.key)));
	const valueType = unionTypes(compatible && different && !append ? [...types, queryNullType] : types,
		compatible ? [] : [incompleteType('query-column-conversion', 'Тип результата объединения или добавления не подтверждён.')]);
	return { valueType, origins: columns.flatMap(column => column?.origins ?? []) };
}
