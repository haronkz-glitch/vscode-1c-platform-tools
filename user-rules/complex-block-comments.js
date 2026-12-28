// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3, id: 'complex-block-comments', version: '1.1.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	execution: 'worker', requires: ['bsl.blocks', 'sdbl.packages', 'checkCancellation'],
	title: 'Комментарии к сложным блокам и запросам',
	description: 'Проверяет, что у большого управляющего блока или многотабличного запроса есть короткое пояснение.',
	area: 'bsl', category: 'style', sourceKinds: ['bsl'],
	defaultEnabled: true, defaultSeverity: 'warning', showSuccessBadge: false,
	references: [{
		title: 'Стандарт 1С №453 «Описание процедур и функций»',
		url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100453.htm', points: ['1'],
	}],
};
//#endregion

const documentation = `В сохранённых процедурах и функциях правило ищет пояснение к управляющей конструкции
(Если, цикл, Попытка) или к оператору со статическим текстом запроса. Метод целиком не проверяется.
Пороги задаёт проект, а не стандарт 1С. Длину строки проверяет BSL Language Server, не это правило.

Блок: по умолчанию от 6 собственных операторов. Ветви одной конструкции считаются вместе,
вложенная конструкция считается за один оператор. Допустим комментарий прямо перед заголовком,
в конце заголовка или в начале первой ветви. Цепочке вложенных блоков достаточно одного пояснения,
если у каждой внешней оболочки одна ветвь, один ребёнок и нет прямой границы условной компиляции;
суммарно у оболочек не более 3 обычных операторов.

Запрос: по умолчанию от 5 употреблений источников в одном статическом пакете. Несколько пакетов
в одном BSL-операторе не суммируются. Напишите пояснение непосредственно над оператором
или на первой его строке. Комментарии внутри текста запроса не учитываются.

Достаточно 1–3 соседних строк // с непустым текстом хотя бы в одной строке. Смысл текста не оценивается.
Если пояснение занимает больше трёх строк, правило отмечает само пояснение вместо заголовка.`;
const changes = '1.1.1 — правило использует bsl.blocks, sdbl.packages API 3.';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkBlocks: { type: 'boolean', title: 'Проверять управляющие блоки', default: true },
	checkQueries: { type: 'boolean', title: 'Проверять запросы', default: true },
	minBlockStatements: { type: 'number', title: 'Минимум собственных операторов блока', default: 6, integer: true, min: 1 },
	minQuerySources: { type: 'number', title: 'Минимум употреблений источников в одном пакете', default: 5, integer: true, min: 1 },
	maxWrapperStatements: { type: 'number', title: 'Максимум обычных команд всех оболочек цепочки', default: 3, integer: true, min: 0 },
};

/** @typedef {import('../docs/code-style-authoring/code-style').BslLayoutBlock} Block */
/** @typedef {import('../docs/code-style-authoring/code-style').QueryLayout} Layout */
/** @typedef {import('../docs/code-style-authoring/code-style').QuerySummary} Summary */
/** @typedef {{ readonly layout: Layout, readonly summary: Summary }} Query */
/** @typedef {import('../docs/code-style-authoring/code-style').CommentRun} Run */
/** @typedef {import('../docs/code-style-authoring/code-style').RangeDto} Range */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue & { anchor: string }} Issue */
/** @typedef {{block: Block, members: number, candidates: Run[]}} Group */
/** @typedef {{uri: string, run: Run, details: string[]}} LongComment */
const maxLines = 3;
const names = { if: 'Если', for: 'Цикл', while: 'Цикл', try: 'Попытка' };
const priority = { before: 0, inline: 1, bodyStart: 2 };

/** @param {Range} r */
function rangeKey(r) {
	return `${r.start.line}:${r.start.character}:${r.end.line}:${r.end.character}`;
}

/** @param {Block} block */
function own(block) { return block.ordinaryCount + block.childIds.length; }

/** @param {readonly Block[]} records @param {number} minimum @param {number} allowance @param {()=>void} cancel */
function blockGroups(records, minimum, allowance, cancel) {
	/** @type {Map<number, Block>} */
	const byId = new Map();
	for (const block of records) { cancel(); byId.set(block.id, block); }
	/** @type {Group[]} */
	const groups = [];
	const assigned = new Set();
	for (let i = records.length - 1; i >= 0; i--) {
		cancel();
		const block = records[i];
		if (own(block) < minimum || assigned.has(block.id)) { continue; }
		/** @type {Group} */
		const group = { block, members: 0, candidates: [] };
		let current = block, spent = 0;
		for (;;) {
			cancel();
			assigned.add(current.id);
			group.members++;
			// Prefer the nearest anchor; within it, before > inline > bodyStart.
			group.candidates.push(...[...current.comments].sort((a, b) => priority[a.placement] - priority[b.placement]));
			const parent = current.parentId === null ? undefined : byId.get(current.parentId);
			if (!parent || assigned.has(parent.id) || parent.branchCount !== 1 || parent.hasDirectConditionalBoundary ||
				parent.childIds.length !== 1 || parent.childIds[0] !== current.id ||
				spent + parent.ordinaryCount > allowance) { break; }
			spent += parent.ordinaryCount;
			current = parent;
		}
		groups.push(group);
	}
	return groups;
}

/** Prefer valid over overlong; within each category preserve another group's only possible shared run if an independent one exists.
 * @param {readonly Run[]} candidates @param {()=>void} cancel @param {Set<string>} [used]
 * @param {Map<string,number>} [lastOwner] @param {number} [index]
 * @returns {Run | undefined}
 */
function choose(candidates, cancel, used, lastOwner, index = 0) {
	let best, bestScore = Infinity;
	for (const run of candidates) {
		cancel();
		const key = rangeKey(run.range);
		if (!run.hasText || run.lineCount < 1 || used?.has(key)) { continue; }
		const shared = (lastOwner?.get(key) ?? index) > index;
		const score = (run.lineCount > maxLines ? 2 : 0) + Number(shared);
		if (score < bestScore) { best = run; bestScore = score; }
		if (score === 0) { break; }
	}
	return best;
}

/** @param {string} uri @param {string} type @param {Range} range @param {string} message @returns {Issue} */
function missing(uri, type, range, message) {
	return { message, location: { uri, range }, anchor: `${type}:${range.start.line}:${range.start.character}:missing-comment` };
}

/** @param {Map<string,LongComment>} long @param {string} uri @param {Run} run @param {string} detail */
function recordLong(long, uri, run, detail) {
	const key = rangeKey(run.range);
	const entry = long.get(key);
	if (entry) { entry.details.push(detail); }
	else { long.set(key, { uri, run, details: [detail] }); }
}

/** @param {readonly Block[]} records @param {string} uri @param {number} minimum @param {number} allowance
 * @param {Issue[]} issues @param {Map<string,LongComment>} long @param {()=>void} cancel */
function checkBlocks(records, uri, minimum, allowance, issues, long, cancel) {
	const groups = blockGroups(records, minimum, allowance, cancel);
	// Only the last group index is needed to know whether the same range is still a future candidate.
	/** @type {Map<string,number>} */
	const lastOwner = new Map();
	for (const [index, group] of groups.entries()) {
		cancel();
		for (const run of group.candidates) { cancel(); lastOwner.set(rangeKey(run.range), index); }
	}
	/** @type {Set<string>} */
	const used = new Set();
	for (const [index, group] of groups.entries()) {
		cancel();
		const { block } = group, name = names[block.kind], count = own(block);
		const run = choose(group.candidates, cancel, used, lastOwner, index);
		if (run) {
			used.add(rangeKey(run.range));
			if (run.lineCount > maxLines) { recordLong(long, uri, run, `блок «${name}»: собственных операторов ${count}, порог ${minimum}`); }
		} else {
			const hint = group.members > 1 ? ' Допустимо одно общее пояснение на цепочку вложенных блоков.' : '';
			issues.push(missing(uri, 'block', block.keywordRange, `В блоке «${name}» собственных операторов: ${count} (порог ${minimum}). ` +
				'Добавьте короткое пояснение перед блоком или в его начале.' + hint));
		}
	}
}

/** @param {readonly Query[]} records @param {string} uri @param {number} minimum
 * @param {Issue[]} issues @param {Map<string,LongComment>} long @param {()=>void} cancel */
function checkQueries(records, uri, minimum, issues, long, cancel) {
	/** @type {Map<string, {query: Query, candidates: Run[]}>} */
	const byStatement = new Map();
	for (const record of records) {
		cancel();
		if (record.summary.sourceCount < minimum) { continue; }
		const key = rangeKey(record.layout.statementRange);
		let group = byStatement.get(key);
		if (!group) {
			group = { query: record, candidates: [] };
			byStatement.set(key, group);
		} else if (record.summary.sourceCount > group.query.summary.sourceCount) {
			group.query = record;
		}
		// The maximum controls the message, but a comment may belong to any qualifying package.
		for (const run of record.layout.comments) { cancel(); group.candidates.push(run); }
	}
	for (const { query, candidates } of byStatement.values()) {
		cancel();
		const run = choose(candidates.sort((a, b) => priority[a.placement] - priority[b.placement]), cancel);
		if (!run) {
			issues.push(missing(uri, 'query', query.layout.statementAnchor, `В запросе источников данных: ${query.summary.sourceCount} (порог ${minimum}). ` +
				'Добавьте короткое пояснение к заданию текста запроса.'));
		} else if (run.lineCount > maxLines) {
			recordLong(long, uri, run, `запрос: источников данных ${query.summary.sourceCount}, порог ${minimum}`);
		}
	}
}

/** @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>} */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const settings = context.settings.options;
	if (!settings.checkBlocks && !settings.checkQueries) { return []; }
	/** @type {Issue[]} */
	const issues = [];
	/** @type {Map<string,LongComment>} */
	const long = new Map();
	let ready = false;
	if (settings.checkBlocks) {
		cancel();
		const result = await context.bsl.blocks();
		cancel();
		if (result.status === 'ready') {
			ready = true;
			checkBlocks(result.records, result.uri, settings.minBlockStatements, settings.maxWrapperStatements, issues, long, cancel);
		}
	}
	if (settings.checkQueries) {
		cancel();
		const result = await context.sdbl.packages({
			include: { layout: true, summary: true }, filter: { hasLayout: true },
		});
		cancel();
		if (result.status === 'ready') {
			ready = true;
			checkQueries(result.packages, result.uri, settings.minQuerySources, issues, long, cancel);
		}
	}
	if (!ready) { return { status: 'skipped' }; }
	for (const { uri, run, details } of long.values()) {
		cancel();
		const range = run.range;
		issues.push({ message: `Сократите поясняющий комментарий: строк ${run.lineCount}, максимум ${maxLines} (${details.join('; ')}).`,
			location: { uri, range }, anchor: `comment:${range.start.line}:${range.start.character}:too-long` });
	}
	return issues.sort((a, b) => {
		cancel();
		const ar = a.location.range, br = b.location.range;
		return ar.start.line - br.start.line || ar.start.character - br.start.character ||
			ar.end.line - br.end.line || ar.end.character - br.end.character || a.anchor.localeCompare(b.anchor);
	});
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
