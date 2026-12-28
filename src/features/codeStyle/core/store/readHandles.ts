import type { FieldRow, PairRow } from './readView';
import type { PairState, ScanResult } from '../types';

/** Projection handles never expose owner objects. An order may keep handles, not the calling view. */
export class RowHandle<R> implements FieldRow<R> {
	readonly #row: FieldRow<R>;
	readonly #check: () => void;
	constructor(row: FieldRow<R>, check: () => void) {
		this.#row = row;
		this.#check = check;
	}
	field<K extends keyof R>(k: K) {
		this.#check();
		return this.#row.field(k);
	}
	pick<K extends keyof R>(keys: readonly K[]) {
		this.#check();
		return this.#row.pick(keys);
	}
	full() {
		this.#check();
		return this.#row.full();
	}
}
export class PairHandle extends RowHandle<PairState> implements PairRow {
	readonly #row: PairRow;
	readonly #check: () => void;
	constructor(row: PairRow, check: () => void) {
		super(row, check);
		this.#row = row;
		this.#check = check;
	}
	target() {
		this.#check();
		return this.#row.target();
	}
	inputs() {
		this.#check();
		return this.#row.inputs();
	}
	uncheckedCount() {
		this.#check();
		return this.#row.uncheckedCount();
	}
	uncheckedAt(i: number) {
		this.#check();
		return this.#row.uncheckedAt(i);
	}
}
export class ScanFields implements FieldRow<ScanResult> {
	constructor(private readonly scan: ScanResult) {}
	field<K extends keyof ScanResult>(k: K) {
		return structuredClone(this.scan[k]);
	}
	pick<K extends keyof ScanResult>(keys: readonly K[]): Pick<ScanResult, K> {
		return Object.fromEntries(keys.filter((k) => Object.hasOwn(this.scan, k)).map((k) => [k, this.field(k)])) as Pick<
			ScanResult,
			K
		>;
	}
	full() {
		return structuredClone(this.scan);
	}
}
