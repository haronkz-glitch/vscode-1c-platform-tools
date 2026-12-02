'use strict';

const rule = {
	id: 'read-attributes-by-reference',
	title: 'Чтение реквизитов по ссылке',
	description: 'Чтение одного реквизита по ссылке может загрузить объект с табличными частями. '
		+ 'Используйте ОбщегоНазначения.ЗначениеРеквизитаОбъекта, для нескольких реквизитов одной ссылки используйте '
		+ 'ОбщегоНазначения.ЗначенияРеквизитовОбъекта.',
	references: [{
		title: 'Стандарт 1С №496 «Чтение отдельных реквизитов объекта из базы данных»',
		url: 'https://its.1c.ru/db/content/v8std/src/300/300/i8100496.htm',
	}],
	area: 'bsl',
	category: 'performance',
	defaultSeverity: 'error',
	defaultEnabled: true,
	sourceKinds: ['bsl'],
	check,
};

const managerKinds = [
	['Catalog', 'Catalogs', 'Справочники', 'code description', 'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['Document', 'Documents', 'Документы', 'number', 'CreateDocument СоздатьДокумент'],
	['ExchangePlan', 'ExchangePlans', 'ПланыОбмена', 'code description', 'CreateNode СоздатьУзел'],
	['ChartOfAccounts', 'ChartsOfAccounts', 'ПланыСчетов', 'code description', 'CreateAccount СоздатьСчет'],
	['ChartOfCharacteristicTypes', 'ChartsOfCharacteristicTypes', 'ПланыВидовХарактеристик', 'code description',
		'CreateItem СоздатьЭлемент CreateFolder СоздатьГруппу'],
	['ChartOfCalculationTypes', 'ChartsOfCalculationTypes', 'ПланыВидовРасчета', 'code description',
		'CreateCalculationType СоздатьВидРасчета'],
	['BusinessProcess', 'BusinessProcesses', 'БизнесПроцессы', 'number', 'CreateBusinessProcess СоздатьБизнесПроцесс'],
	['Task', 'Tasks', 'Задачи', 'number description', 'CreateTask СоздатьЗадачу'],
];
const searchMethods = {
	code: 'FindByCode НайтиПоКоду',
	description: 'FindByDescription НайтиПоНаименованию',
	number: 'FindByNumber НайтиПоНомеру',
};
const managers = new Map();
const referenceKinds = new Map();
for (const [kind, en, ru, searches, create] of managerKinds) {
	const ref = new Set(['FindByAttribute НайтиПоРеквизиту GetRef ПолучитьСсылку EmptyRef ПустаяСсылка',
		...searches.split(' ').map(key => searchMethods[key])].join(' ').toLowerCase().split(' '));
	const manager = { kind, ref, object: new Set(create.toLowerCase().split(' ')) };
	managers.set(en.toLowerCase(), manager);
	managers.set(ru.toLowerCase(), manager);
	referenceKinds.set(kind.toLowerCase(), kind);
}
const word = (token) => token?.kind === 'word' && /^[\p{L}_]/u.test(token.text);
const keyOf = (token) => token?.text.toLowerCase();
const filled = new Set(['значениезаполнено', 'valueisfilled']);
const each = new Set(['каждого', 'each']);
const earlyLoopExit = new Set(['прервать', 'break', 'продолжить', 'continue', 'перейти', 'goto']);
const literal = (token) => token?.kind === 'string' && /^"(?:[^"]|"")*"$/u.test(token.text)
	? token.text.slice(1, -1).replaceAll('""', '"') : undefined;

function fieldTypes(types) {
	if (!types.length) { return undefined; }
	const values = types.map(type => {
		const match = /^(?:cfg:)?(\w+?)(Ref|Object)\.([\p{L}\p{M}\p{N}_]+)$/iu.exec(type);
		const kind = match && referenceKinds.get(match[1].toLowerCase());
		return kind ? { kind, name: match[3], mode: match[2].toLowerCase() } : undefined;
	});
	return values.every(Boolean) ? values : undefined;
}

function merge(values) {
	if (!values.length || values.some(value => !value)) { return undefined; }
	const merged = [];
	for (const value of values.flat()) {
		if (!merged.some(other => other.mode === value.mode && other.kind === value.kind && other.name === value.name
			&& other.section === value.section && other.literal === value.literal && other.fields === value.fields)) {
			merged.push(value);
		}
	}
	return merged;
}

function join(target, branches) {
	for (const name of new Set(branches.flatMap(branch => [...branch.keys()]))) {
		target.set(name, merge(branches.map(branch => branch.get(name))));
	}
}

function clearStructures(environment) {
	for (const [name, values] of environment) {
		if (values?.some(value => value.mode === 'structure')) { environment.set(name, undefined); }
	}
}

function pairs(tokens) {
	const stack = [];
	const result = new Map();
	for (const [index, token] of tokens.entries()) {
		if (token.text === '(' || token.text === '[') { stack.push([index, token.text === '(' ? ')' : ']']); }
		if (token.text === ')' || token.text === ']') {
			const open = stack.pop();
			if (open?.[1] === token.text) { result.set(open[0], index); }
		}
	}
	return result;
}

function flowGroups(model, tokens) {
	const indices = new Map(tokens.map((token, index) => [token, index]));
	const groups = new Map();
	for (const body of model.bodies) {
		const start = indices.get(body.headerStart);
		const groupStart = indices.get(model.bodies[body.constructIndex].headerStart);
		const clauses = groups.get(groupStart) ?? [];
		clauses.push({ kind: body.kind, start, content: indices.get(body.headerEnd) + 1, end: indices.get(body.boundary) });
		groups.set(groupStart, clauses);
	}
	const directives = [];
	for (const [index, token] of tokens.entries()) {
		if (token.kind !== 'preprocessor') { continue; }
		const directive = /^#\s*(\p{L}+)/u.exec(keyOf(token))?.[1];
		switch (directive) {
			case 'если': case 'if':
				directives.push([{ kind: 'if', start: index, content: index + 1 }]);
				break;
			case 'иначеесли': case 'elsif': case 'иначе': case 'else': {
				const clauses = directives.at(-1);
				if (!clauses) { break; }
				clauses.at(-1).end = index;
				clauses.push({ kind: directive === 'else' || directive === 'иначе' ? 'else' : 'elsif',
					start: index, content: index + 1 });
				break;
			}
			case 'конецесли': case 'endif': {
				const clauses = directives.pop();
				if (!clauses) { break; }
				clauses.at(-1).end = index;
				groups.set(clauses[0].start, clauses);
				break;
			}
		}
	}
	return groups;
}

function positionRange(first, last) {
	const start = first.range.start;
	const end = last.range.end;
	return first === last && first.kind === 'string' ? {
		start: { ...start, character: start.character + 1 },
		end: { ...end, character: end.character - 1 },
	} : { start, end };
}

async function check(context) {
	const result = await context.analyzeBsl();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	if (!context.readBslMetadata) { return []; }
	const { model } = result;
	const tokens = model.tokens.filter(token => token.kind !== 'comment');
	const groups = flowGroups(model, tokens);
	const close = pairs(tokens);
	const issues = [];
	const metadata = new Map();
	const owner = await context.readBslMetadata();
	let globals;

	function checkCancellation() {
		if (context.cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
	}
	function object(variant) {
		const key = [variant.kind.toLowerCase(), variant.name.toLowerCase()].join('.');
		if (!metadata.has(key)) {
			const current = owner?.kind.toLowerCase() === variant.kind.toLowerCase() &&
				owner.name.toLowerCase() === variant.name.toLowerCase() ? owner : context.readBslMetadata(variant.kind, variant.name);
			metadata.set(key, current);
		}
		return metadata.get(key);
	}
	function report(start, end, range, name) {
		const receiver = tokens.slice(start, end).map((token, index) => {
			const previous = tokens[start + index - 1]?.range.end;
			const position = token.range.start;
			const separator = index && (previous.line !== position.line || previous.character !== position.character) ? ' ' : '';
			return separator + token.text;
		}).join('');
		const replacement = 'ОбщегоНазначения.ЗначениеРеквизитаОбъекта(' + receiver + ', "' + name + '")';
		issues.push({
			message: 'Чтение реквизита "' + name + '" по ссылке. В серверном коде используйте ' + replacement + '.',
			location: { uri: model.uri, range },
		});
	}
	function initial(token, environment) {
		const name = keyOf(token);
		if (environment.has(name)) { return environment.get(name); }
		if (!owner) { return undefined; }
		if (name === 'этотобъект' || name === 'thisobject') { return [{ kind: owner.kind, name: owner.name, mode: 'object' }]; }
		const attr = findAttribute(owner.attributes, name);
		if (attr) { return fieldTypes(attr.types); }
		const section = owner.tabularSections.find(section => section.name.toLowerCase() === name);
		return section && [{ kind: owner.kind, name: owner.name, mode: 'section', section: section.name }];
	}
	function findAttribute(fields, name) {
		return fields.find(field => field.name.toLowerCase() === name || field.aliases?.some(alias => alias.toLowerCase() === name));
	}
	async function member(values, name) {
		const results = await Promise.all((values ?? []).map(async value => {
			if (value.mode === 'structure') { return { next: value.fields.get(name) }; }
			if (!['ref', 'object', 'row'].includes(value.mode)) { return {}; }
			const dto = await object(value);
			if (!dto) { return {}; }
			const section = value.mode === 'row' && dto.tabularSections.find(entry => entry.name === value.section);
			const attr = findAttribute(section?.attributes ?? (value.mode === 'row' ? [] : dto.attributes), name);
			if (attr) { return { referenceAttribute: value.mode === 'ref', next: fieldTypes(attr.types) }; }
			if (value.mode !== 'row') {
				const section = dto.tabularSections.find(entry => entry.name.toLowerCase() === name);
				if (section) { return { next: [{ ...value, mode: 'section', section: section.name }] }; }
			}
			return {};
		}));
		return { confirmed: results.length > 0 && results.every(entry => entry.referenceAttribute),
			next: merge(results.map(entry => entry.next)) };
	}
	function rows(values) {
		if (values?.every(value => value.mode === 'section')) { return values.map(value => ({ ...value, mode: 'row' })); }
		return undefined;
	}
	async function argumentsOf(open, end, environment, mayWrite = false) {
		const args = [];
		const writable = [];
		let start = open + 1;
		for (let index = start; index <= end; index++) {
			if (index === end || tokens[index].text === ',') {
				args.push(await expression(start, index, environment));
				if (mayWrite && index === start + 1 && word(tokens[start])) { writable.push(keyOf(tokens[start])); }
				start = index + 1;
			} else {
				index = close.get(index) ?? index;
			}
		}
		for (const name of writable) {
			if (environment.has(name)) { environment.set(name, undefined); }
		}
		if (mayWrite) {
			for (const name of globals) { environment.set(name, undefined); }
			if (args.some(arg => arg?.some(value => value.mode === 'structure'))) { clearStructures(environment); }
		}
		return args;
	}
	function stringName(values) {
		const first = values?.[0].literal;
		return first !== undefined && values.every(value => value.literal?.toLowerCase() === first.toLowerCase()) ? first : undefined;
	}
	function structure(args) {
		const names = stringName(args[0])?.split(',').map(name => name.trim().toLowerCase());
		return names && [{ mode: 'structure', fields: new Map(names.map((name, index) => [name, args[index + 1]])) }];
	}
	function callResult(value, method) {
		if (value.mode === 'manager') {
			const mode = value.methods.ref.has(method) ? 'ref' : value.methods.object.has(method) ? 'object' : undefined;
			return mode && [{ mode, kind: value.kind, name: value.name }];
		}
		if (value.mode === 'ref' && (method === 'получитьобъект' || method === 'getobject')) {
			return [{ ...value, mode: 'object' }];
		}
		return undefined;
	}
	async function chain(start, end, environment, write = false) {
		const token = tokens[start];
		const name = keyOf(token);
		const next = tokens[start + 1];
		const label = literal(token);
		let index = start + 1;
		let values;
		const manager = managers.get(name);
		if (manager && next?.text === '.' && word(tokens[start + 2]) &&
			!environment.has(name) && !findAttribute(owner?.attributes ?? [], name)) {
			values = [{ mode: 'manager', kind: manager.kind, name: tokens[start + 2].text, methods: manager }];
			index = start + 3;
		} else if (label !== undefined) {
			values = [{ mode: 'literal', literal: label }];
		} else if (token.text === '(' && close.get(start) < end) {
			index = close.get(start) + 1;
			values = await expression(start + 1, index - 1, environment);
		} else if ((name === 'новый' || name === 'new') && word(next)) {
			index = start + 2;
			const type = keyOf(next);
			if (close.get(index) < end && tokens[index].text === '(') {
				const args = await argumentsOf(index, close.get(index), environment);
				index = close.get(index) + 1;
				if (type === 'структура' || type === 'structure') { values = structure(args); }
			}
		} else if ((word(token) || token.text === '?') && next?.text === '(' && close.get(index) < end) {
			const args = await argumentsOf(index, close.get(index), environment, token.text !== '?' && !filled.has(name));
			index = close.get(index) + 1;
			if (token.text === '?' && args.length === 3) { values = merge(args.slice(1)); }
		} else if (word(token)) {
			values = initial(token, environment);
		}
		while (index < end) {
			checkCancellation();
			const receiverEnd = index;
			const operator = tokens[index].text;
			let range;
			let memberName;
			if (operator === '.' && word(tokens[index + 1]) && index + 1 < end) {
				const property = tokens[index + 1];
				range = property.range;
				memberName = property.text;
				index += 2;
				if (tokens[index]?.text === '(' && close.get(index) < end) {
					const method = memberName.toLowerCase();
					const returned = merge((values ?? []).map(value => callResult(value, method)));
					await argumentsOf(index, close.get(index), environment, !returned);
					if (values?.some(value => value.mode === 'structure')) { clearStructures(environment); }
					values = returned;
					index = close.get(index) + 1;
					continue;
				}
			} else if (operator === '[' && close.get(index) < end) {
				const last = close.get(index);
				const key = await expression(index + 1, last, environment);
				memberName = stringName(key);
				if (memberName !== undefined) {
					let firstToken = index + 1;
					let lastToken = last - 1;
					while (tokens[firstToken].text === '(' && close.get(firstToken) === lastToken) {
						firstToken++;
						lastToken--;
					}
					range = positionRange(tokens[firstToken], tokens[lastToken]);
				}
				index = last + 1;
				const row = rows(values);
				if (row) { values = row; continue; }
			} else {
				break;
			}
			if (memberName === undefined) { values = undefined; continue; }
			const access = await member(values, memberName.toLowerCase());
			if (access.confirmed && !(write && index === end)) { report(start, receiverEnd, range, memberName); }
			values = access.next;
		}
		return { values, end: index };
	}
	async function expression(start, end, environment, write = false) {
		let sole;
		for (let index = start; index < end;) {
			checkCancellation();
			const result = await chain(index, end, environment, write);
			if (index === start && result.end === end) { sole = result.values; }
			index = result.end;
		}
		return sole;
	}
	function assignment(start, end) {
		if (!word(tokens[start])) { return undefined; }
		let index = start + 1;
		while (index < end) {
			const token = tokens[index];
			if (token.text === '=') { return index; }
			if (token.text === '.' && word(tokens[index + 1])) { index += 2; }
			else if (token.text === '[' && close.get(index) < end) { index = close.get(index) + 1; }
			else { break; }
		}
		return undefined;
	}
	function declarations(start, end, environment) {
		for (let index = start; index < end; index++) {
			if (!['перем', 'var'].includes(keyOf(tokens[index])) || tokens[index - 1]?.text === '.') { continue; }
			do {
				if (word(tokens[++index])) { environment.set(keyOf(tokens[index]), undefined); }
				index++;
			} while (tokens[index]?.text === ',');
		}
	}
	function withoutAssignments(start, end, incoming) {
		const environment = new Map(incoming);
		for (let index = start; index < end; index++) {
			const previous = tokens[index - 1]?.text;
			const next = tokens[index + 1]?.text;
			if (tokens[index].keyword === 'for' && each.has(keyOf(tokens[index + 1])) && word(tokens[index + 2])) {
				environment.set(keyOf(tokens[index + 2]), undefined);
			}
			if (word(tokens[index]) && (next === '=' && previous !== '.' ||
				['(', ','].includes(previous) && [')', ','].includes(next))) {
				environment.set(keyOf(tokens[index]), undefined);
			}
			if (next === '(' && word(tokens[index]) && !filled.has(keyOf(tokens[index]))) {
				for (const name of globals) { environment.set(name, undefined); }
			}
		}
		clearStructures(environment);
		return environment;
	}
	function parameters(clause, environment) {
		const open = clause.start + 2;
		const end = close.get(open);
		if (end === undefined) { return; }
		for (let index = open + 1; index < end; index++) {
			if (index === open + 1 || tokens[index - 1].text === ',') {
				if (['знач', 'val'].includes(keyOf(tokens[index]))) { index++; }
				if (word(tokens[index])) { environment.set(keyOf(tokens[index]), undefined); }
			}
			index = close.get(index) ?? index;
		}
	}
	const moduleEnvironment = new Map();
	let declarationStart = 0;
	for (const clauses of groups.values()) {
		const clause = clauses[0];
		if (clause.kind !== 'procedure' && clause.kind !== 'function') { continue; }
		declarations(declarationStart, clause.start, moduleEnvironment);
		declarationStart = clause.end + 1;
	}
	declarations(declarationStart, tokens.length, moduleEnvironment);
	globals = new Set(moduleEnvironment.keys());

	async function scan(start, end, environment) {
		for (let index = start; index < end;) {
			checkCancellation();
			const clauses = groups.get(index);
			if (clauses) {
				const first = clauses[0];
				const last = clauses.at(-1);
				switch (first.kind) {
					case 'procedure': case 'function': {
						const declared = new Map();
						parameters(first, declared);
						declarations(first.content, first.end, declared);
						const local = new Map([...moduleEnvironment, ...declared]);
						const savedGlobals = globals;
						globals = new Set([...globals].filter(name => !declared.has(name)));
						await scan(first.content, first.end, local);
						globals = savedGlobals;
						break;
					}
					case 'if': {
						const branches = [];
						const remaining = new Map(environment);
						for (const clause of clauses) {
							await expression(clause.start + 1, clause.content - 1, remaining);
							const branch = new Map(remaining);
							await scan(clause.content, clause.end, branch);
							branches.push(branch);
						}
						if (last.kind !== 'else') { branches.push(remaining); }
						join(environment, branches);
						break;
					}
					case 'for': case 'while': {
						const possibleWrites = withoutAssignments(first.start, first.end, environment);
						const loop = new Map(possibleWrites);
						if (first.kind === 'for' && each.has(keyOf(tokens[first.start + 1]))
							&& ['из', 'in'].includes(keyOf(tokens[first.start + 3]))) {
							const values = await expression(first.start + 4, first.content - 1, loop);
							loop.set(keyOf(tokens[first.start + 2]), rows(values));
						} else {
							await expression(first.start + 1, first.content - 1, loop);
						}
						await scan(first.content, first.end, loop);
						const hasEarlyExit = tokens.slice(first.content, first.end).some((token, index) =>
							word(token) && earlyLoopExit.has(keyOf(token)) && tokens[first.content + index - 1]?.text !== '.');
						const exit = hasEarlyExit ? possibleWrites : withoutAssignments(first.start, first.content, environment);
						join(environment, [exit, loop]);
						break;
					}
					case 'try': {
						const body = new Map(environment);
						const caught = withoutAssignments(first.content, first.end, environment);
						await scan(first.content, first.end, body);
						await scan(last.content, last.end, caught);
						join(environment, [body, caught]);
						break;
					}
				}
				index = last.end + 1;
				continue;
			}
			const token = tokens[index];
			if (token.text === '~' && word(tokens[index + 1]) && tokens[index + 2]?.text === ':') {
				for (const name of environment.keys()) { environment.set(name, undefined); }
				index += 3;
				continue;
			}
			if (token.kind === 'annotation' || token.kind === 'preprocessor' || token.text === ';' || token.keyword === 'async') {
				index++;
				continue;
			}
			let stop = index + 1;
			for (; stop < end && tokens[stop].text !== ';' && !groups.has(stop); stop++) {
				if (tokens[stop].kind === 'preprocessor' || tokens[stop].kind === 'annotation') { break; }
				stop = close.get(stop) ?? stop;
			}
			const equal = assignment(index, stop);
			if (equal === undefined) {
				await expression(index, stop, environment);
			} else {
				if (equal > index + 1) { await expression(index, equal, environment, true); clearStructures(environment); }
				const values = await expression(equal + 1, stop, environment);
				if (equal === index + 1) { environment.set(keyOf(token), values); }
			}
			index = stop;
		}
	}
	await scan(0, tokens.length, new Map(moduleEnvironment));
	return issues;
}

module.exports = { apiVersion: 1, rule };
