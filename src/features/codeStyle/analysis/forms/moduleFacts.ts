import type { FormBindingEvidence } from '../../contracts/form';
import type { BslAnalysisResult, BslToken } from '../bsl/types';

class AffectedNames {
	private any = false;
	private readonly names = new Set<string>();
	add(name?: string) {
		if (!name) {
			this.any = true;
		} else {
			this.names.add(name.toLowerCase());
		}
	}
	has(name?: string) {
		return this.any || (!!name && this.names.has(name.toLowerCase()));
	}
}
export interface FormModuleFacts {
	readonly complete: boolean;
	readonly dynamicAttributes?: boolean;
	hasProcedure(name: string): boolean;
	commandCanChange(command: string, owner?: string): boolean;
	handlerCanChange(kind: FormBindingEvidence['ownerKind'], owner?: string): boolean;
	pathCanChange(root: string, item?: string, rootMissing?: boolean): boolean;
}
const collections = {
	commands: new Set(['команды', 'commands']),
	items: new Set(['элементы', 'items']),
	form: new Set(['этаформа', 'thisform', 'этотобъект', 'thisobject']),
};
const addMethods = new Set([
	'добавить',
	'add',
	'вставить',
	'insert',
	'удалить',
	'delete',
	'очистить',
	'clear',
]);
function literal(token?: BslToken): string | undefined {
	return token?.kind === 'string' && /^"(?:[^"]|"")*"$/u.test(token.text)
		? token.text.slice(1, -1).replaceAll('""', '"')
		: undefined;
}
/** Only tokens of this saved module; never interprets strings/comments as code or follows arbitrary calls. */
export function formModuleFacts(analysis: BslAnalysisResult | undefined, check = () => {}): FormModuleFacts {
	const commands = new AffectedNames(),
		items = new AffectedNames(),
		changesPath = new AffectedNames();
	const commandLinks = new AffectedNames(),
		handlers = new AffectedNames(),
		commandHandlers = new AffectedNames(),
		itemHandlers = new AffectedNames(),
		attributes = new AffectedNames();
	let opaqueForm = false;
	const procedures = new Set<string>();
	if (analysis?.status === 'ready') {
		for (const b of analysis.model.bodies) {
			if (b.kind === 'procedure' && b.parentIndex === null) {
				procedures.add(b.name.text.toLowerCase());
			}
		}
		const t = analysis.model.codeTokens;
		const word = (i: number) => (t[i]?.kind === 'word' ? t[i].text.toLowerCase() : '');
		const s = (i: number) => t[i]?.text;
		for (let i = 0; i < t.length; i++) {
			check();
			const w = word(i),
				next = s(i + 1);
			const collection = collections.commands.has(w)
				? commands
				: collections.items.has(w)
					? items
					: undefined;
			if (collection && next === '.' && addMethods.has(word(i + 2)) && s(i + 3) === '(') {
				const name = literal(t[i + 4]);
				collection.add(name && [',', ')'].includes(s(i + 5)) ? name : undefined);
			}
			// Direct Items.Name.Property = value; unknown receiver can target any item.
			const owner =
				s(i - 1) === '.' &&
				s(i - 3) === '.' &&
				(collections.items.has(word(i - 4)) || collections.commands.has(word(i - 4)))
					? word(i - 2)
					: undefined;
			const affectedHandlers = owner && collections.commands.has(word(i - 4))
				? commandHandlers
				: owner && collections.items.has(word(i - 4))
					? itemHandlers
					: handlers;
			if (next === '=') {
				if (w === 'путькданным' || w === 'datapath') {
					changesPath.add(owner);
				}
				if (w === 'имякоманды' || w === 'commandname') {
					commandLinks.add(owner);
				}
				if (w === 'действие' || w === 'action') {
					affectedHandlers.add(owner);
				}
			}
			if ((w === 'установитьдействие' || w === 'setaction') && next === '(') {
				affectedHandlers.add(owner);
			}
			if ((w === 'изменитьреквизиты' || w === 'changeattributes') && next === '(') {
				attributes.add();
			}
			// An entire form/collection escapes into a call. Reading Items.X does not escape Items.
			const argumentStart = collection && s(i - 1) === '.' && collections.form.has(word(i - 2)) ? i - 2 : i;
			if (['(', ','].includes(s(argumentStart - 1)) && [',', ')'].includes(next)) {
				if (collections.form.has(w)) {
					opaqueForm = true;
				} else {
					collection?.add();
				}
			}
		}
	}
	const complete = analysis?.status !== 'skipped';
	return {
		complete,
		dynamicAttributes: opaqueForm || attributes.has(),
		hasProcedure: (name) => procedures.has(name.toLowerCase()),
		commandCanChange: (name, owner) =>
			!complete || opaqueForm || commands.has(name) || commandLinks.has(owner) || items.has(owner),
		handlerCanChange: (kind, owner) =>
			!complete ||
			opaqueForm ||
			handlers.has(owner) ||
			(kind === 'command' && (commands.has(owner) || commandHandlers.has(owner))) ||
			(kind === 'item' && (items.has(owner) || itemHandlers.has(owner))),
		// Changing the form's attribute list can introduce a missing root, but cannot invent a member on a known metadata object.
		pathCanChange: (root, item, rootMissing = true) =>
			!complete ||
			opaqueForm ||
			items.has(item) ||
			changesPath.has(item) ||
			(rootMissing && attributes.has(root)),
	};
}
