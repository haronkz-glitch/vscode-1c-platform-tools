import type { StructuredCommandResult } from '../../../shared/commandExecutionTypes';
import type { CodeStyleError } from '../contracts/targets';
import type { JsonObject, JsonValue } from './types';

export const ISSUE_DATA_LIMIT = 95_000;
const shortened = '… [текст причины сокращён]';

export function actionData(action: string, incomplete: boolean, result: JsonValue): JsonObject {
	return { action, incomplete, result };
}

function jsonStringLength(text: string): number { return JSON.stringify(text).length - 2; }

export function boundedIssueCauses<T>(
	errors: readonly T[], toDto: (error: T) => JsonValue, budget = ISSUE_DATA_LIMIT,
): JsonValue[] {
	const causes: JsonValue[] = [];
	let remaining = budget - ',"errors":[]'.length;
	for (const error of errors) {
		const cause = toDto(error);
		remaining -= JSON.stringify(cause).length + (causes.length ? 1 : 0);
		if (remaining < 0) { break; }
		causes.push(cause);
	}
	return causes;
}

export function issueFailure(
	{ code, message }: CodeStyleError, action?: string, details?: JsonObject,
): StructuredCommandResult {
	const { projectKey, checkMode, issueId, errors } = details ?? {};
	const result = {
		status: 'error',
		...(typeof projectKey === 'string' && { projectKey }),
		...((checkMode === 'all' || checkMode === 'changes') && { checkMode }),
		...(typeof issueId === 'string' && { issueId }),
	};
	let operation = action === undefined ? {} : { action };
	const envelope = (text: string) => ({ ...operation, error: { code, message: text }, result });
	const messageSize = jsonStringLength(message);
	let remaining = ISSUE_DATA_LIMIT - JSON.stringify(envelope('')).length;
	if (remaining < messageSize && (code === 'unknownAction' || remaining < jsonStringLength(shortened))) {
		operation = {};
		remaining = ISSUE_DATA_LIMIT - JSON.stringify(envelope('')).length;
	}

	let causes: JsonValue[] = [];
	if (messageSize > remaining) {
		let low = 0;
		let high = Math.min(message.length, remaining);
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (jsonStringLength(message.slice(0, middle) + shortened) <= remaining) { low = middle; }
			else { high = middle - 1; }
		}
		message = message.slice(0, low) + shortened;
	} else if (Array.isArray(errors)) {
		causes = boundedIssueCauses(errors, cause => cause, remaining - messageSize);
	}
	const data = { ...envelope(message), result: { ...result, ...(causes.length && { errors: causes }) } };
	return { success: false, exitCode: 1, stdout: '', stderr: message, data };
}
