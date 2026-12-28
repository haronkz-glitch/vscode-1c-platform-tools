import type { TargetDescriptor } from '../../contracts/targets';
import type { PropertyCoverage } from '../../contracts/diagnostics';
import type { CodeStyleError } from '../../contracts/targets';
import type { PairState, PairStatus } from '../types';
import type { Basis } from './contracts';
import type { PairRow } from './readView';

export interface PairRecord extends PropertyCoverage {
	readonly basis: Basis;
	readonly status: PairStatus;
	readonly error?: CodeStyleError;
}
export function pairTarget(target: TargetDescriptor): TargetDescriptor {
	return { ...structuredClone(target), metadata: target.metadata && structuredClone(target.metadata) };
}
export class PairReader implements PairRow {
	constructor(private readonly record: PairRecord) {}
	private get visible() {
		const p = this.record;
		return p.status === 'completed' && !p.basis.stale && !p.basis.hidden;
	}
	field<K extends keyof PairState>(key: K): PairState[K] {
		const p = this.record,
			b = p.basis,
			t = b.ticket;
		let value: unknown;
		switch (key) {
			case 'targetKey':
			case 'sourceKey':
				value = t.target[key as 'targetKey' | 'sourceKey'];
				break;
			case 'projectKey':
			case 'ruleId':
			case 'area':
			case 'category':
			case 'severity':
			case 'sourceVersion':
				value = t[key as 'projectKey' | 'ruleId' | 'area' | 'category' | 'severity' | 'sourceVersion'];
				break;
			case 'status':
				value = p.status;
				break;
			case 'stale':
				value = b.stale || !!b.hidden;
				break;
			case 'uri':
				value = b.uris.target;
				break;
			case 'error':
				value = p.error;
				break;
			case 'unchecked':
			case 'unverifiedPropertyKeys':
			case 'checkedPropertyKeys':
				value = this.visible ? p[key as keyof PropertyCoverage] : undefined;
				break;
		}
		return (value && typeof value === 'object' ? structuredClone(value) : value) as PairState[K];
	}
	pick<K extends keyof PairState>(keys: readonly K[]): Pick<PairState, K> {
		return Object.fromEntries(
			keys.filter((k) => k !== 'unchecked' || (this.visible && this.record.unchecked)).map((k) => [k, this.field(k)])
		) as Pick<PairState, K>;
	}
	full(): PairState {
		return this.pick([
			'projectKey',
			'ruleId',
			'targetKey',
			'sourceKey',
			'area',
			'category',
			'severity',
			'status',
			'stale',
			'uri',
			'sourceVersion',
			'checkedPropertyKeys',
			'unverifiedPropertyKeys',
			'unchecked',
			'error',
		]);
	}
	target() {
		return pairTarget(this.record.basis.ticket.target);
	}
	inputs() {
		const { ticket, projections, confirmed } = this.record.basis;
		return {
			confirmed,
			dependencies: structuredClone(ticket.dependencies),
			...(projections && { projections: structuredClone(projections) }),
		};
	}
	uncheckedCount() {
		return this.visible ? (this.record.unchecked?.length ?? 0) : 0;
	}
	uncheckedAt(i: number) {
		return this.visible && this.record.unchecked?.[i] ? structuredClone(this.record.unchecked[i]) : undefined;
	}
}
