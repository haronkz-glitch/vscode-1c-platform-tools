import type { BslBodySpacing } from '../../contracts/bslLayout';
import type { BslModel } from './types';

export function bodySpacing({ bodies, nonBlankPrefix }: BslModel, check: () => void): BslBodySpacing[] {
	const records: BslBodySpacing[] = [];
	for (const { kind, headerStart, headerEnd, boundary, inlineStart, inlineEnd } of bodies) {
		check();
		if (inlineStart || inlineEnd) { continue; }
		const first = headerEnd.range.end.line + 1, end = boundary.range.start.line;
		if (end <= first) { continue; }
		records.push({
			kind, keywordText: headerStart.text, keywordRange: headerStart.range, headerEndRange: headerEnd.range,
			boundaryText: boundary.text, boundaryRange: boundary.range,
			nonBlankLines: nonBlankPrefix[end] - nonBlankPrefix[first],
			blankAfterHeader: nonBlankPrefix[first] === nonBlankPrefix[first + 1],
			blankBeforeBoundary: nonBlankPrefix[end - 1] === nonBlankPrefix[end],
		});
	}
	return records;
}
