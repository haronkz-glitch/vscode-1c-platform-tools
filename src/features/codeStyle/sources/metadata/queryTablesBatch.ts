import type { CancellationToken } from 'vscode';
import type { ResidentRequest } from '../../../metadata/mdSparrowResident';
import type { MdSparrowRunResult } from '../../../metadata/mdSparrowRunner';
import { LocalCancellation } from '../../cache/hostCache';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { withReadParams, type MetadataReadEnvironment, type QueryTablesBatchParams, type QueryTablesParams } from './metadataReadCache';

export type QueryTablesRead = { environment: MetadataReadEnvironment; root: string; params: QueryTablesParams; token: CancellationToken };
export type QueryTablesJob = QueryTablesRead & { resolve(value: MdSparrowRunResult): void; reject(error: unknown): void };
type Invoke = (request: ResidentRequest) => Promise<MdSparrowRunResult>;
const batchOp = 'cf-md-query-tables-batch';

export function sameQueryTables(a: QueryTablesRead, b: QueryTablesRead): boolean {
	return a.environment.runtime === b.environment.runtime && a.environment.stamp === b.environment.stamp &&
		a.root === b.root && a.environment.support === b.environment.support && a.params.ignoreSupport === b.params.ignoreSupport &&
		a.params.schemaVersion === b.params.schemaVersion && a.params.lang === b.params.lang;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function split(stdout: string, count: number): MdSparrowRunResult[] {
	const invalid = () => new SourceDataError('sourceReadFailed', 'Некорректный ответ ' + batchOp);
	let parsed: unknown;
	try { parsed = JSON.parse(stdout); } catch { throw invalid(); }
	if (!record(parsed) || !Array.isArray(parsed.results) || parsed.results.length !== count) { throw invalid(); }
	return parsed.results.map((item: unknown) => {
		if (record(item) && item.ok === true && record(item.result)) {
			return { exitCode: 0, stdout: JSON.stringify(item.result), stderr: '' };
		}
		if (record(item) && item.ok === false && typeof item.error === 'string' && item.error.trim()) {
			return { exitCode: 2, stdout: '', stderr: item.error };
		}
		throw invalid();
	});
}

// One lane owns this assignment until its command and params-file cleanup finish.
// Only capability is remembered here; object results remain in MetadataReadCache.
export class QueryTablesBatches {
	private readonly unsupported = new WeakMap<MetadataReadEnvironment['runtime'], number>();
	supported({ environment }: QueryTablesRead) {
		return this.unsupported.get(environment.runtime) !== environment.stamp;
	}

	async execute(jobs: readonly QueryTablesJob[], invoke: Invoke): Promise<void> {
		const first = jobs[0];
		const live = new Set(jobs);
		const group = new LocalCancellation();
		const reject = (job: QueryTablesJob, error: unknown) => {
			if (live.delete(job)) { job.reject(error); }
			if (!live.size) { group.cancel(); }
		};
		const valid = (job: QueryTablesJob): boolean => {
			if (!live.has(job)) { return false; }
			try { checkCancellation(job.token); job.environment.current(); return true; }
			catch (error) { reject(job, error); return false; }
		};
		const subs = jobs.map(job => job.token.onCancellationRequested(() =>
			reject(job, new SourceDataError('cancelled', 'Операция отменена.'))));
		const send = (payload: QueryTablesParams | QueryTablesBatchParams, token: CancellationToken, check: () => void) =>
			withReadParams(first.environment.support ? payload : { ...payload, ignoreSupport: true }, file => {
				check();
				checkCancellation(token);
				return invoke({ args: ['read-json', '--params', file], cwd: first.root, token, label: 'read-json ' + payload.op });
			});
		const resolve = (job: QueryTablesJob, value: MdSparrowRunResult) => {
			if (valid(job)) { live.delete(job); job.resolve(value); }
		};
		const single = async (job: QueryTablesJob) => {
			if (!valid(job)) { return; }
			try { resolve(job, await send(job.params, job.token, job.environment.current)); }
			catch (error) { reject(job, error); }
		};
		try {
			const positions = jobs.filter(valid);
			if (positions.length <= 1) {
				if (positions.length) { await single(positions[0]); }
				return;
			}
			const { schemaVersion, lang, ignoreSupport } = first.params;
			const response = await send({ op: batchOp, objectXmls: positions.map(j => j.params.objectXml),
				schemaVersion, lang, ignoreSupport }, group.token, () => { for (const job of positions) { valid(job); } });
			if (!positions.some(valid)) { return; }
			if (response.exitCode === 2 && response.stderr.trim() === 'неизвестный read op: ' + batchOp) {
				this.unsupported.set(first.environment.runtime, first.environment.stamp);
				for (const job of positions) { await single(job); }
				return;
			}
			const results = response.exitCode === 0 ? split(response.stdout, positions.length) : positions.map(() => response);
			positions.forEach((job, index) => resolve(job, results[index]));
		} catch (error) {
			for (const job of live) { reject(job, error); }
		} finally {
			for (const sub of subs) { sub.dispose(); }
			group.dispose();
		}
	}
}
