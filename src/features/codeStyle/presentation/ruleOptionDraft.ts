import type { EffectiveRuleSettings, RuleOptionDefinition } from '../contracts/rule';
import { validOptionValue } from '../core/ruleCatalog/validateRule';
import type { SettingsRuleNode } from './settingsTreeModel';

type Value = EffectiveRuleSettings['options'][string];
type Edit = { value: Value; raw?: string; error?: undefined } | { value?: undefined; raw: string; error: string };

function numberError(option: RuleOptionDefinition): string {
	const bounds = [option.min === undefined ? '' : `от ${option.min}`,
		option.max === undefined ? '' : `до ${option.max}`].filter(Boolean);
	return ['Введите', option.integer ? 'целое число' : 'число', ...bounds].join(' ') + '.';
}

export class RuleOptionDraft {
	private readonly edits = new Map<string, Edit>();

	get dirty(): boolean { return this.edits.size > 0; }
	get invalid(): boolean { return [...this.edits.values()].some(edit => edit.error !== undefined); }

	change(node: SettingsRuleNode, key: unknown, raw: unknown, valueAsNumber: unknown): boolean {
		const schema = node.rule.options;
		if (typeof key !== 'string' || !schema || !Object.hasOwn(schema, key)) { return false; }
		const option = schema[key];
		let edit: Edit;
		if (option.type === 'number') {
			if (typeof raw !== 'string' || !(valueAsNumber === null || typeof valueAsNumber === 'number' && Number.isFinite(valueAsNumber))) {
				return false;
			}
			// Accept the decimal syntax of input[type=number], including scientific notation.
			if (raw.trim() !== raw || !/^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || Number(raw) !== valueAsNumber ||
				!validOptionValue(option, valueAsNumber)) {
				this.edits.set(key, { raw, error: numberError(option) });
				return true;
			}
			edit = { value: valueAsNumber, raw };
		} else {
			if (valueAsNumber !== undefined || !validOptionValue(option, raw)) { return false; }
			edit = { value: raw };
		}
		if (edit.value === node.settings.options[key]) { this.edits.delete(key); }
		else { this.edits.set(key, edit); }
		return true;
	}

	fields(node: SettingsRuleNode) {
		return Object.entries(node.rule.options ?? {}).map(([key, option]) => {
			const edit = this.edits.get(key);
			const saved = node.settings.options[key];
			return { ...option, key, label: option.title ?? key, saved, value: edit?.raw ?? edit?.value ?? saved, error: edit?.error };
		});
	}

	patch(): Record<string, Value> {
		return Object.fromEntries([...this.edits].map(([key, edit]) => {
			if (edit.value === undefined) { throw new Error(edit.error); }
			return [key, edit.value];
		}));
	}
}
