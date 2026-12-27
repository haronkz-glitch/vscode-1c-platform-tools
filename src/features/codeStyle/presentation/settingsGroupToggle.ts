import { groupChecked } from '../core/settingsSelection';
import type { SettingsGroupNode } from './settingsTreeModel';
import type { ScopeSection, SourceGroup } from './sourceSettingsTree';

type Parent = ScopeSection | SourceGroup | SettingsGroupNode;

export interface GroupToggle {
	readonly kind: 'groupToggle';
	readonly id: string;
	readonly parent: Parent;
	readonly checked: boolean;
}

// VS Code resolves delayed checkbox events by ID, even across touch mode sessions.
let nextId = 0;

export class SettingsGroupToggles {
	private readonly rows = new WeakMap<Parent, GroupToggle>();

	rowFor(parent: Parent): GroupToggle | undefined {
		const total = parent.kind === 'scope' ? parent.leaves.length : parent.children.length;
		if (!total || parent.enabledCount === undefined) { return undefined; }
		let row = this.rows.get(parent);
		if (!row) {
			row = { kind: 'groupToggle', id: `groupToggle:${++nextId}`, parent, checked: groupChecked(total, parent.enabledCount) };
			this.rows.set(parent, row);
		}
		return row;
	}

	has(row: GroupToggle): boolean {
		return this.rows.get(row.parent) === row;
	}
}
