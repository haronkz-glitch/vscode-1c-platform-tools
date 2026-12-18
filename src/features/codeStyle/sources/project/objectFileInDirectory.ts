import type { SourceFormat } from '../../../../shared/projectLayout';

export function objectFileInDirectory(format: SourceFormat, directory: string, name: string): string {
	return format === 'edt' ? `${directory}/${name}/${name}.mdo` : `${directory}/${name}.xml`;
}
