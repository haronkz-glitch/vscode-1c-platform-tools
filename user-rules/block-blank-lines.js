'use strict';

const MAX_COMPACT_LINES = 3;

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) {
		throw new Error('Проверка отменена.');
	}
}

function checkBody(body, nonblank, uri, issues) {
	const { kind, headerStart: start, headerEnd: header, boundary } = body;
	if (body.inlineStart || body.inlineEnd) { return; }
	const first = header.range.end.line + 1;
	const last = boundary.range.start.line - 1;
	if (last < first) { return; }
	const count = nonblank[boundary.range.start.line] - nonblank[first];
	const details = `непустых строк в теле — ${count}, порог — ${MAX_COMPACT_LINES}.`;
	function report(token, side, message) {
		const { line, character } = start.range.start;
		issues.push({
			message,
			location: { uri, range: token.range },
			anchor: `${kind}:${line}:${character}:${side}`,
		});
	}
	if (count === 0) {
		report(header, 'empty-body', `В пустом теле «${start.text}» не должно быть пустых строк: ${details}`);
		return;
	}
	const needsBlank = count > MAX_COMPACT_LINES;
	const requirement = needsBlank ? 'нужна пустая строка' : 'лишние пустые строки';
	const blankAfter = nonblank[first] === nonblank[first + 1];
	const blankBefore = nonblank[last] === nonblank[last + 1];
	if (blankAfter !== needsBlank) {
		report(header, 'after-header', `После заголовка «${start.text}» ${requirement}: ${details}`);
	}
	if (blankBefore !== needsBlank) {
		report(boundary, 'before-boundary', `Перед «${boundary.text}» ${requirement}: ${details}`);
	}
}

async function check(context) {
	checkCancellation(context.cancellation);
	if (typeof context.analyzeBsl !== 'function') {
		throw new Error('Для block-blank-lines требуется версия Code Style с общим анализатором BSL (context.analyzeBsl).');
	}
	const result = await context.analyzeBsl();
	checkCancellation(context.cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	const { bodies, nonBlankPrefix, uri } = result.model;
	const issues = [];
	for (const body of bodies) {
		checkCancellation(context.cancellation);
		checkBody(body, nonBlankPrefix, uri, issues);
	}
	return issues.sort((a, b) => {
		const first = a.location.range.start;
		const second = b.location.range.start;
		return first.line - second.line || first.character - second.character || a.anchor.localeCompare(b.anchor);
	});
}

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'block-blank-lines',
		title: 'Пустые строки в блочных конструкциях',
		description: `Проверяет каждую ветвь отдельно. При числе непустых строк до ${MAX_COMPACT_LINES} включительно пустые строки по краям лишние, при большем числе — обязательны.`,
		area: 'bsl',
		category: 'style',
		sourceKinds: ['bsl'],
		prefetch: ['target'],
		defaultEnabled: true,
		defaultSeverity: 'warning',
		check,
	},
};
