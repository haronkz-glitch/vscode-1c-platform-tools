import {
	formFields,
	type FormCoverage,
	type FormRootAttribute,
	type FormCallProjection,
	type FormPartSelection,
	type FormRecord,
	type FormPartsReply,
	type FormSelection,
} from '../../contracts/form';
import { dynamicListPart } from './dynamicListFields';
import { noPropertySources,partialFact,getFormProperty,itemIdentity,attributeIdentity,unknownFact,type PropertySources } from './formProperties';
import type { CancellationToken } from 'vscode';
import { checkCancellation } from '../../core/sourceError';
import { typeDescription } from '../metadata/resolveTypes';
import type { FormContentModel } from './formModel';
import { objectMap, partNeedsRead } from './selection';

export interface InternalCallFilter {
	names?: readonly string[];
	itemNames?: readonly string[];
	commandNames?: readonly string[];
	parameterNames?: readonly string[];
	callContext?: readonly ('mode' | 'main' | 'handlers')[];
}

function callContext(model: FormContentModel, filter: InternalCallFilter | undefined, check: () => void) {
	const select = (section: 'items' | 'commands' | 'parameters', names?: readonly string[]) => {
		if (!names?.length || !model.complete(section)) { return; }
		const wanted = new Set(names.map(n => n.toLowerCase()));
		return model.records(section).filter(r => r.name && wanted.has(r.name.toLowerCase()));
	};
	let handlers: string[] | undefined;
	if (filter?.callContext?.includes('handlers') && model.complete('events') && model.complete('commands') && model.complete('items')) {
		handlers = [];
		for (const b of model.bindingCandidates(check, ['event', 'action'])) {
			if (b.referenceUnknown) { handlers = undefined; break; }
			handlers.push(b.reference.toLowerCase());
		}
	}
	const items = select('items', filter?.itemNames)?.map(({ name, type }) => ({ name, type }));
	const commands = select('commands', filter?.commandNames)?.map(c => c.name!);
	const parameters = select('parameters', filter?.parameterNames)?.map(r =>
		({ name: r.name!, key: r.key, types: typeDescription(r.source.type) }));
	return { ...(items && { items }), ...(commands && { commands }), ...(parameters && { parameters }), ...(handlers && { handlers }) };
}

function pass(
	selection: FormPartSelection,
	values: Readonly<Record<string, string | readonly string[] | undefined>>,
): boolean {
	for (const [field, wanted] of Object.entries(selection.filter ?? {}) as [string, readonly string[]][]) {
		if (field === 'propertyNames') {
			continue;
		}
		const raw = values[field],
			actual = typeof raw === 'string' ? [raw] : (raw ?? []);
		const exact = field === 'keys' || field === 'parentKeys' || field === 'ownerKeys';
		if (!wanted.some((w) => actual.some((a) => (exact ? a === w : a.toLowerCase() === w.toLowerCase())))) {
			return false;
		}
	}
	return true;
}
function coverage(
	selection: FormPartSelection,
	complete: boolean,
	ids: readonly { readonly key: string; readonly name?: string }[],
): FormCoverage {
	const f = selection.filter as Readonly<Record<string, readonly string[]>> | undefined;
	const requested: { by: 'keys' | 'names'; value: string; status: 'present' | 'absent' | 'unknown' }[] = [];
	for (const by of ['keys', 'names'] as const) {
		for (const value of f?.[by] ?? []) {
			const present = ids.some((r) =>
				by === 'keys' ? r.key === value : r.name?.toLowerCase() === value.toLowerCase(),
			);
			requested.push({
				by,
				value,
				status: present
					? 'present'
					: complete &&
						  partNeedsRead(selection) &&
						  Object.keys(f ?? {}).every((k) => k === by || k === 'propertyNames')
						? 'absent'
						: 'unknown',
			});
		}
	}
	return {
		complete,
		status: complete ? 'ready' : 'partial',
		scope: f && Object.keys(f).length ? 'filtered' : 'full',
		reasons: complete ? [] : ['Неполный состав формы или неизвестная базовая форма.'],
		...(requested.length && { requested }),
	};
}
function projectProperties(v: unknown, wanted?: readonly string[]): unknown {
	if (!objectMap(v) || !wanted) {
		return v;
	}
	return Object.fromEntries(
		Object.entries(v).filter(([k]) => wanted.some((n) => n.toLowerCase() === k.toLowerCase())),
	);
}
export function emptyFormParts(selection: FormSelection): FormPartsReply {
	return {
		parts: selection.select.map((p) => ({
			section: p.section,
			records: [],
			coverage: { ...coverage(p,true,[]),...((p.section==='callArguments'||p.section==='dynamicListFields')&&{unscopedReasons:[]}) },
		})) as FormPartsReply['parts'],
	};
}
export function selectFormParts(
	model: FormContentModel,
	selection: FormSelection,
	check: () => void,
	sources:PropertySources=noPropertySources,
): FormPartsReply {
	return {
		parts: selection.select.map((p) => {
			check();
			if (!partNeedsRead(p)) {
				return { section: p.section, records: [], coverage: {...coverage(p,true,[]),...((p.section==='callArguments'||p.section==='dynamicListFields')&&{unscopedReasons:[]})} };
			}
			if(p.section==='dynamicListFields'){return dynamicListPart(model,p,sources,check);}
			if (p.section === 'contextAssignments' || p.section==='callArguments') {
				// The form remains in Data. Only selected roots and the independently selected main cross the port.
				const filter = p.filter as InternalCallFilter | undefined;
				const wanted = new Set((filter?.names ?? []).map(n => n.toLowerCase()));
				const needsMain = p.section === 'contextAssignments' || filter?.callContext?.includes('main');
				const attributes: FormRootAttribute[] = [], mains: FormRootAttribute[] = [];
				for (const r of model.records('attributes')) {
					check();
					if (r.parentKey !== undefined || !r.name) { continue; }
					const match = wanted.has(r.name.toLowerCase()), main = needsMain && r.source.main === true;
					if (!match && !main) { continue; }
					const item = { key: r.key, name: r.name, types: typeDescription(r.source.type) };
					if (match) { attributes.push(item); }
					if (main) { mains.push(item); }
				}
				const rootsComplete = model.complete('attributes');
				const projection: FormCallProjection = { attributes, rootsComplete, own: model.own,
					...(needsMain && { main: mains.length === 1 ? mains[0] : undefined, mainCertain: rootsComplete && mains.length <= 1 }),
					...(p.section === 'callArguments' && callContext(model, filter, check)) };
				// Internal names restrict the transfer, not the coverage of resolved assignment facts.
				return { section: p.section, projection, coverage: coverage({ section: p.section }, rootsComplete, []) };
			}
			if (p.section === 'bindings') {
				const kinds = p.filter?.kinds;
				const selected = (kind: string) => kinds === undefined || kinds.includes(kind);
				const records = [...model.bindingCandidates(check, kinds)].filter((r) =>
					pass(p, {
						keys: r.key,
						ownerKeys: r.ownerKey,
						ownerNames: r.ownerName,
						kinds: r.bindingKind,
						eventNames: r.eventName,
					}),
				);
				return {
					section: p.section,
					records,
					coverage: coverage(
						p,
						(!selected('localCommand') || (model.complete('items') && model.complete('commands'))) &&
							(!selected('action') || model.complete('commands')) &&
							(!selected('event') || (model.complete('events') && model.complete('items'))),
						records,
					),
				};
			}
			if (p.section === 'dataPaths') {
				const records = model
					.records('items')
					.filter(
						(r) =>
							typeof r.source.dataPath === 'string' &&
							pass(p, { keys: r.key, names: r.name, types: typeof r.type === 'string' ? r.type : undefined }),
					)
					.map((r) => {
						check();
						return model.pathEvidence(r);
					});
				return {
					section: p.section,
					records,
					coverage: coverage(
						p,
						model.complete('items'),
						records.map((r) => ({ key: r.key, name: r.itemName })),
					),
				};
			}
			const records: FormRecord[] = [];
			for (const row of model.records(p.section)) {
				check();
				const { source, ...identity } = row;
				const type = p.section === 'attributes' && p.filter?.types ? typeDescription(source.type) : undefined;
				if (
					!pass(p, {
						keys: row.key,
						names: row.name,
						types: type
							? [...(type.types ?? []), ...(type.typeSets ?? [])]
							: typeof row.type === 'string'
								? row.type
								: undefined,
						parentKeys: typeof row.parentKey === 'string' ? row.parentKey : undefined,
						ownerKeys: typeof row.ownerKey === 'string' ? row.ownerKey : undefined,
					})
				) {
					continue;
				}
				const out: { key: string } & Record<string, unknown> = { ...identity };
				for (const field of p.fields ?? formFields[p.section].filter(s=>s!=='propertyFacts')) {
					let v: unknown = source[field];
					if(field==='propertyFacts' && (p.section==='items'||p.section==='attributes')){
					v=(p.filter?.propertyNames??[]).map(n=>getFormProperty(p.section==='items'?'item':'attribute',row,n,sources));
					} else if (field === 'types') {
						v = source.type === undefined ? undefined : (type ?? typeDescription(source.type));
					} else if (field === 'commandRef') {
						v = objectMap(source.properties) ? source.properties.CommandName : undefined;
					} else if (field === 'keyParameter') {
						v = source.key;
					} else if (field === 'properties' || field === 'structuredProperties') {
						v = projectProperties(
							v,
							p.filter && 'propertyNames' in p.filter ? p.filter.propertyNames : undefined,
						);
					}
					if (v !== undefined && v !== null) {
						out[field] = v;
					}
				}
				records.push(out);
			}
			const closed = model.complete(p.section) && p.section !== 'attributes'; // Java can omit additional columns, never prove their absence.
			const shape=coverage(p,closed,records);
			if((p.section==='items'||p.section==='attributes') && p.fields?.includes('propertyFacts') && records.some(r=>r.propertyFacts?.some(partialFact))){
				return {section:p.section,records,coverage:{...shape,status:'partial',complete:false,
					unscopedReasons:shape.reasons,reasons:[...shape.reasons,'Не подтверждены запрошенные свойства.']}};
			}
			return { section: p.section, records, coverage: shape };
		}) as FormPartsReply['parts'],
	};
}

/** Plan from matched records, not the raw list of requested field names. No Java or XML on an MD-only projection. */
export async function readSelectedFormParts(model:FormContentModel,selection:FormSelection,token:CancellationToken,
	confirm:(names:readonly string[])=>Promise<ReadonlyMap<string,'present'|'absent'|'unknown'>>) {
	const check=()=>checkCancellation(token), names=new Set<string>();let needsOverlay=false;
	const planned=selectFormParts(model,selection,check,{reference:n=>{names.add(n);return 'unknown';},
		supplement:(_s,_r,n)=>{needsOverlay=true;return unknownFact(n);}});
	if(!names.size && (!needsOverlay||!model.supplement)){return planned;}
	const [refs,overlay]=await Promise.all([names.size?confirm([...names]):undefined,needsOverlay?model.supplement?.(token):undefined]);check();
	const ids=new Map<string,string>(),counts=new Map<string,number>(); const count=(k:string)=>counts.set(k,(counts.get(k)??0)+1); if(overlay){for(const row of model.records('items')){
		if(row.name && (!row.parentKey || ids.has(row.parentKey))){const k=itemIdentity(row.parentKey?ids.get(row.parentKey)!:'',row.name,row.id);ids.set(row.key,k);count(k);}
	}for(const row of model.records('attributes')){if(!row.parentKey&&row.name){count(attributeIdentity(row.name));}}}
	return selectFormParts(model,selection,check,{reference:n=>refs?.get(n)==='present'?'present':'unknown',
		supplement:(scope,row,n)=>{const key=scope==='item'?ids.get(row.key):row.name && attributeIdentity(row.name);
			const fact=key&&counts.get(key)===1&&overlay?.[scope].get(key)?.get(n);return model.own&&fact?fact:unknownFact(n);}});
}
