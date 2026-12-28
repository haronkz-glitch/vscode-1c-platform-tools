import type { BslBodySpacing } from '../../contracts/bslLayout';
import type { BslBody } from './types';

export function bodySpacing(body: BslBody, nonBlankPrefix: readonly number[]): BslBodySpacing | undefined {
	const first = body.headerEnd.range.end.line + 1, end = body.boundary.range.start.line;
	if (body.inlineStart || body.inlineEnd || end <= first) { return; }
	return {
		nonBlankLines: nonBlankPrefix[end] - nonBlankPrefix[first],
		blankAfterHeader: nonBlankPrefix[first] === nonBlankPrefix[first + 1],
		blankBeforeBoundary: nonBlankPrefix[end - 1] === nonBlankPrefix[end],
	};
}
