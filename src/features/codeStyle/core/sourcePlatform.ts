import type { ProjectRef } from '../contracts/targets';
import { fileURLToPath } from 'node:url';

/** Host installs editor services. Data uses only the published source context. */
export const sourcePlatform: {
	fileUri(file: string): string;
	filePath(uri: string, strict?: boolean): string | undefined;
	directories(project: ProjectRef): ReadonlySet<string>;
	dirty(key: string): boolean;
	decode(bytes: Uint8Array, uri: string): PromiseLike<string>;
} = {
	fileUri(file) {
		const path = process.platform === 'win32' ? file.replace(/\\/g, '/').replace(/^([A-Z]):/, drive => drive.toLowerCase()) : file;
		const encoded = path.split('/').map(segment => encodeURIComponent(segment)
			.replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');
		return 'file:' + (encoded.startsWith('//') ? '' : encoded.startsWith('/') ? '//' : '///') + encoded;
	},
	filePath: uri => uri.startsWith('file:') ? fileURLToPath(uri) : undefined,
	directories() { throw new Error('Не переданы исключения проекта.'); },
	dirty: () => false,
	decode() { throw new Error('Декодирование BSL доступно в Extension Host.'); },
};
