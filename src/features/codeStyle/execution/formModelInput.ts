import type { CancellationToken } from 'vscode';
import type { FormContentModel } from '../analysis/forms/formModel';
import { LocalCancellation } from '../cache/hostCache';
import type { EarlyFormRead } from '../contracts/sourceProvider';
import { checkCancellation } from '../core/sourceError';
import { persistedVersion } from '../core/sourceVersion';
import { InputGroup } from '../sources/freshness/inputGroups';
import { stale, type TargetInputs } from '../sources/freshness/inputs';

/** At most one early form load can compete for the two physical Data lanes. */
export class FormReadAhead {
	private busy = false;

	start<T>(load: (hold: EarlyFormRead['holdPhysicalRead']) => Promise<T>): Promise<T> | undefined {
		if (this.busy) { return; }
		this.busy = true;
		let physical: Promise<unknown> | undefined;
		const reading = load(read => { physical = read; });
		const release = () => {
			const done = () => { this.busy = false; };
			if (physical) { void physical.then(done, done); }
			else { done(); }
		};
		void reading.then(release, release);
		return reading;
	}
}

type ModelReader = (token: CancellationToken, early?: EarlyFormRead) => Promise<FormContentModel>;
type Version = string | null;
type PreparedModel = { model: Promise<FormContentModel>; descriptorVersion: Version; verify?: Parameters<EarlyFormRead['bindVersionCheck']>[0] };
type ConfirmedModel = { model: FormContentModel; publish?: () => void };

/** Early work carries evidence for adoption; only actual requests own a dependency. */
export class FormModelInput {
	private readonly group: InputGroup;
	private readonly users = new Set<string>();
	private actualVersion?: Promise<Version>;
	private normal?: Promise<FormContentModel>;
	private early?: {
		cancellation: LocalCancellation;
		reading: Promise<PreparedModel | undefined>;
		confirmed?: Promise<ConfirmedModel | undefined>;
	};

	constructor(private readonly inputs: TargetInputs, private readonly descriptorUri: string, private readonly sourceKey: string,
		private readonly load: ModelReader) {
		this.group = new InputGroup(inputs);
	}

	prepare(ahead: FormReadAhead): boolean {
		if (this.early || this.actualVersion) { return false; }
		const cancellation = new LocalCancellation();
		const reading = ahead.start(async holdPhysicalRead => {
			const descriptorVersion = await this.savedDescriptorVersion().catch(() => undefined);
			checkCancellation(cancellation.token);
			if (descriptorVersion === undefined) { return; }
			let verify: PreparedModel['verify'];
			const model = this.load(cancellation.token, { descriptorVersion, holdPhysicalRead, bindVersionCheck: check => { verify = check; } });
			// Keep the slot until this load settles even if nobody ever asks for it.
			const settled = () => ({ model, descriptorVersion, verify });
			return model.then(settled, settled);
		});
		if (!reading) { cancellation.dispose(); return false; }
		this.early = { cancellation, reading };
		return true;
	}

	abandon(): void {
		const early = this.early;
		this.early = undefined;
		early?.cancellation.cancel();
		early?.cancellation.dispose();
	}

	inputsFor(id: string): InputGroup | undefined { return this.users.has(id) ? this.group : undefined; }

	async read(id: string, token: CancellationToken, runToken: CancellationToken, header: () => Promise<unknown>): Promise<FormContentModel> {
		this.users.add(id);
		this.actualVersion ??= this.group.reader()(this.descriptorUri, { reason: 'direct' }).catch(error => {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
			return null;
		});
		const version = await this.actualVersion;
		checkCancellation(token);
		const [model] = await Promise.all([this.model(version, token, runToken), header()]);
		checkCancellation(token);
		return model;
	}

	private async model(version: Version, token: CancellationToken, runToken: CancellationToken) {
		const early = this.early;
		if (early) {
			// The first demand adopts the snapshot; later requests share its captured inputs and Data receipt.
			const ready = await (early.confirmed ??= this.confirm(early.reading, version));
			checkCancellation(token);
			if (ready) {
				ready.publish?.();
				ready.publish = undefined;
				return ready.model;
			}
		}
		return this.normal ??= this.load(runToken);
	}

	private async confirm(reading: Promise<PreparedModel | undefined>, version: Version): Promise<ConfirmedModel | undefined> {
		const prepared = await reading;
		if (!prepared) { return; }
		if (prepared.descriptorVersion !== version) { stale(); }
		if (!prepared.verify && await this.savedDescriptorVersion() !== version) { stale(); }
		const publish = await prepared.verify?.();
		return { model: await prepared.model, publish };
	}

	private async savedDescriptorVersion(): Promise<Version> {
		const { uri } = this.inputs.resolve(this.descriptorUri, this.sourceKey);
		return persistedVersion(uri, false, true);
	}
}
