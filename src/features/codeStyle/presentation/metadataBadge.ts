import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { viewBox, type IconTheme, type ThemedIcon } from '../../metadata/objectBelonging';
import { stableHash } from '../core/identity';
import type { Severity } from '../contracts/diagnostics';

type BadgeState = Severity | 'valid';
const colors: Record<BadgeState, [string, string]> = {
	error: ['#A54B42', '#CC8277'],
	warning: ['#DCB36A', '#DDB774'],
	information: ['#476E91', '#89A8C4'],
	hint: ['#626A72', '#A4ABB1'],
	valid: ['#48765A', '#8AB198'],
};
const symbols: Record<BadgeState, string> = {
	error: '<path d="M2.8 2.8l2.4 2.4m0-2.4L2.8 5.2"/>',
	warning: '<path d="M4 2.1v2.1"/><circle cx="4" cy="5.7" r=".65" stroke="none"/>',
	information: '<circle cx="4" cy="2.3" r=".65" stroke="none"/><path d="M4 4v1.8"/>',
	hint: '<circle cx="4" cy="4" r="1" stroke="none"/>',
	valid: '<path d="M2.1 4l1.3 1.4 2.6-2.7" fill="none"/>',
};

/** Append to the finished icon so supplier marks and their existing masks stay intact. */
export function composeMetadataBadge(svg: string, state: BadgeState, theme: IconTheme): string {
	const box = viewBox(svg);
	const end = svg.lastIndexOf('</svg>');
	if (!box || end < 0) { throw new Error('Некорректная пиктограмма SVG.'); }
	const dark = theme === 'dark';
	const color = colors[state][dark ? 1 : 0];
	const ink = dark || state === 'warning' ? '#24282C' : '#FFFFFF';
	const scale = Math.min(box.width, box.height) / 16;
	const badge = `\t<g transform="translate(${box.x} ${box.y}) scale(${scale})">\n` +
		`\t\t<circle cx="4" cy="4" r="3.55" fill="${color}" stroke="${dark ? '#25292D' : '#FFFFFF'}" stroke-width=".8"/>\n` +
		`\t\t<g fill="${ink}" stroke="${ink}" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">${symbols[state]}</g>\n\t</g>\n`;
	return svg.slice(0, end) + badge + svg.slice(end);
}

export class MetadataBadgeCache {
	private readonly icons = new Map<string, vscode.Uri | undefined>();

	constructor(private readonly storage: vscode.Uri) {}

	decorate(base: ThemedIcon, state: BadgeState): ThemedIcon {
		const variant = (theme: IconTheme): vscode.Uri | undefined => {
			const source = base[theme].fsPath;
			const key = stableHash(source, theme, state);
			if (!this.icons.has(key)) {
				try {
					const svg = composeMetadataBadge(fs.readFileSync(source, 'utf8'), state, theme);
					const directory = path.join(this.storage.fsPath, 'metadata-tree-icons', 'code-style');
					const output = path.join(directory, key + '.svg');
					fs.mkdirSync(directory, { recursive: true });
					fs.writeFileSync(output, svg);
					this.icons.set(key, vscode.Uri.file(output));
				} catch (error) {
					this.icons.set(key, undefined);
					logger.warn(`Не удалось добавить значок Code Style: ${String(error)}`);
				}
			}
			return this.icons.get(key);
		};
		const light = variant('light');
		const dark = variant('dark');
		return light && dark ? { light, dark } : base;
	}
}
