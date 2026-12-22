import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const version = 1;
const maxLength = 512;

export function createIssueCursor(key: Uint8Array = randomBytes(32)) {
	const sign = (payload: string) => createHmac('sha256', key).update(payload).digest('base64url');
	return {
		encode(project: string, request: string, revision: string, position: number): string {
			const payload = Buffer.from(JSON.stringify([version, project, request, revision, position])).toString('base64url');
			return payload + '.' + sign(payload);
		},
		decode(cursor: string) {
			if (cursor.length > maxLength || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)) { return undefined; }
			const [payload, signature] = cursor.split('.');
			if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(payload)))) { return undefined; }
			try {
				const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
				if (!Array.isArray(decoded) || decoded.length !== 5) { return undefined; }
				const [format, project, request, revision, position] = decoded;
				if (format !== version || typeof project !== 'string' || typeof request !== 'string' ||
					typeof revision !== 'string' || !revision || !Number.isSafeInteger(position) || position <= 0) {
					return undefined;
				}
				return { project, request, revision, position: position as number };
			} catch { return undefined; }
		},
	};
}
