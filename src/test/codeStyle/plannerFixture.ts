import * as sourceVersion from '../../features/codeStyle/core/sourceVersion';
import * as inputs from '../../features/codeStyle/sources/freshness/inputs';
import * as scanSelection from '../../features/codeStyle/core/scanSelection';
import * as gitCoverage from '../../features/codeStyle/core/gitCoverage';
import * as identity from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import * as bslProducer from '../../features/codeStyle/core/bslProducer';
import * as bslSaveResults from '../../features/codeStyle/core/bslSaveResults';
import * as settingsScanWork from '../../features/codeStyle/core/settingsScanWork';
import * as settingsObservation from '../../features/codeStyle/core/settingsObservation';
import * as scanLedger from '../../features/codeStyle/core/store/scanLedger';
import * as assignmentLifecycle from '../../features/codeStyle/workers/assignmentLifecycle';
import * as storeProtocol from '../../features/codeStyle/workers/storeProtocol';
import * as workQueue from '../../features/codeStyle/core/scanWorkQueue';
import * as projects from '../../features/codeStyle/sources/project/projectSource';
import { logger } from '../../shared/logger';
import * as cache from '../../features/codeStyle/cache/cache';
import { loadSubject } from './loadSubject';
import { createConfigurationCache } from '../../features/codeStyle/execution/engine';

export function plannerFixture(projectByExplicitRoot: typeof projects.projectByExplicitRoot, produceBsl = bslProducer.produceBsl) {
	return loadSubject<{ ScanPlanner: typeof ScanPlanner }>('core/scanPlanner.ts', {
		'./bslProducer': { ...bslProducer, produceBsl },
		'./bslSaveResults': bslSaveResults,
		'./settingsScanWork': settingsScanWork, './settingsObservation': settingsObservation,
		'./store/scanLedger': scanLedger, '../workers/assignmentLifecycle': assignmentLifecycle,
		'../workers/storeProtocol': storeProtocol,
		'./sourceVersion': sourceVersion,
		'../../../shared/logger': { logger }, './identity': identity,
		'../sources/freshness/inputs': inputs, '../execution/engine': { createConfigurationCache },
		'../cache/cache': cache, './scanSelection': scanSelection, './scanWorkQueue': workQueue,
		'./gitCoverage': gitCoverage, './issueStore': { IssueStore },
		'../sources/project/projectSource': { ...projects, projectByExplicitRoot },
	});
}
