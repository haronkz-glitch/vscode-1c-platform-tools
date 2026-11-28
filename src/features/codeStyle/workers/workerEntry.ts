import { runTarget } from '../core/targetRunner';
import { WorkerRules } from './workerRules';
import { serveWorker } from './workerTransport';

const rules = new WorkerRules();
serveWorker((task, token, ruleToken, source) => runTarget(task, task.rules, ref => rules.load(ref), token, ruleToken, source),
	(id, revision) => rules.invalidate(id, revision));
