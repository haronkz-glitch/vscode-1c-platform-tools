import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMON_MODULES_DIRECTORY, objectFileInDirectory, sourceDirectory } from '../../../../shared/objectPaths';
import { SourceDataError } from '../../core/sourceError';
import type { ProjectRef, TargetDescriptor } from '../../contracts/targets';
import type { BslModuleInfo } from './types';

function describeModule(project: ProjectRef, target: TargetDescriptor): BslModuleInfo {
	if (target.sourceKind !== 'bsl') {
		throw new SourceDataError('unsupportedSource', 'Сведения о модуле доступны только для BSL.');
	}
	const { format, sourceRoot, uri } = target;
	const edt = format === 'edt';
	const relative = path.relative(sourceRoot, fileURLToPath(uri)).split(path.sep).join('/');
	const common = (edt ? /^CommonModules\/([^/]+)\/Module\.bsl$/i : /^CommonModules\/([^/]+)\/Ext\/Module\.bsl$/i).exec(relative);
	if (common) {
		const { configuration, others } = project.layout;
		const isBase = [configuration, ...others].some(root => root && !root.isExtension && root.format === format
			&& path.relative(sourceRoot, sourceDirectory(root)) === '');
		return { kind: 'common', name: common[1], isBase };
	}
	const configuration = (edt ? /^Configuration\/([^/]+)\.bsl$/i : /^Ext\/([^/]+)\.bsl$/i).exec(relative);
	switch (configuration?.[1].toLowerCase()) {
		case 'managedapplicationmodule': return { kind: 'managedApplication' };
		case 'ordinaryapplicationmodule': return { kind: 'ordinaryApplication' };
		case 'sessionmodule': return { kind: 'session' };
	}
	const form = edt ? /^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Module\.bsl$/i :
		/^(?:CommonForms|(?:[^/]+\/[^/]+\/)?Forms)\/[^/]+\/Ext\/Form\/Module\.bsl$/i;
	const command = edt ? /^(?:CommonCommands|(?:[^/]+\/[^/]+\/)?Commands)\/[^/]+\/CommandModule\.bsl$/i :
		/^(?:CommonCommands|(?:[^/]+\/[^/]+\/)?Commands)\/[^/]+\/Ext\/CommandModule\.bsl$/i;
	const service = edt ? /^(?:HTTP|Web)Services\/[^/]+\/Module\.bsl$/i : /^(?:HTTP|Web)Services\/[^/]+\/Ext\/Module\.bsl$/i;
	if (form.test(relative)) { return { kind: 'form' }; }
	if (command.test(relative)) { return { kind: 'command' }; }
	if (service.test(relative)) { return { kind: 'service' }; }
	return { kind: 'other' };
}

export function createModuleInfo(project: ProjectRef, target: TargetDescriptor) {
	let info: BslModuleInfo | undefined;
	let uri: string | undefined;
	const moduleInfo = () => info ??= Object.freeze(describeModule(project, target));
	function commonModuleUri() {
		const module = moduleInfo();
		if (module.kind !== 'common') { return undefined; }
		return uri ??= pathToFileURL(path.join(target.sourceRoot,
			objectFileInDirectory(target.format, COMMON_MODULES_DIRECTORY, module.name))).href;
	}
	return { moduleInfo, commonModuleUri };
}
