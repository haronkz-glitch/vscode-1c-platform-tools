'use strict';

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) {
		throw new Error('Проверка отменена.');
	}
}

function checkBody(body, nonblank, uri, issues, maxCompactLines) {
	const { kind, headerStart: start, headerEnd: header, boundary } = body;
	if (body.inlineStart || body.inlineEnd) { return; }
	const first = header.range.end.line + 1;
	const last = boundary.range.start.line - 1;
	if (last < first) { return; }
	const count = nonblank[boundary.range.start.line] - nonblank[first];
	const details = `непустых строк в теле — ${count}, порог — ${maxCompactLines}.`;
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
	const needsBlank = count > maxCompactLines;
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
	const { maxCompactLines } = context.settings.options;
	const issues = [];
	for (const body of bodies) {
		checkCancellation(context.cancellation);
		checkBody(body, nonBlankPrefix, uri, issues, maxCompactLines);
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
		description: 'Проверяет пустые строки по краям каждой ветви отдельно. Максимальный размер компактного тела настраивается.',
		area: 'bsl',
		category: 'style',
		sourceKinds: ['bsl'],
		prefetch: ['target'],
		defaultEnabled: true,
		defaultSeverity: 'warning',
		options: {
			maxCompactLines: {
				type: 'number',
				title: 'Максимум непустых строк компактного блока',
				description: 'До указанного числа непустых строк включительно пустые строки по краям тела не нужны; при большем числе обязательны.',
				default: 3,
				min: 1,
				integer: true,
			},
		},
		check,
	},
};
