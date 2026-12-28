import type { BslCallSyntax } from '../../contracts/bslCalls';
import type { BslExportContext } from '../../contracts/bslExports';
import { excludedCallWord, excludedNeutralWord } from './callFacts';
import { appendGroup } from './orderedGroups';
import { isNameToken } from './assignmentScopes';
import { createBranchTracker } from './branchTracker';
import { bslContextMasks } from './prospectiveCallScope';
import type { BslBody, BslModel, BslModuleInfo, BslToken } from './types';

const { managedClient, ordinaryClient, server, externalConnection } = bslContextMasks;
const clients = managedClient | ordinaryClient, clientServer = clients | server, all = clientServer | externalConnection;
const modes = Object.keys(bslContextMasks) as BslExportContext[];
const contexts = Array.from({ length: all + 1 }, (_, mask) => modes.filter(mode => mask & bslContextMasks[mode]));
const annotations = new Map([
	['наклиенте', clients], ['atclient', clients],
	['насервере', server], ['atserver', server],
	['насерверебезконтекста', server], ['atservernocontext', server],
	['наклиентенасервере', clientServer], ['atclientatserver', clientServer],
	['наклиентенасерверебезконтекста', clientServer], ['atclientatservernocontext', clientServer],
]);
const flags = new Map([
	['тонкийклиент', managedClient], ['thinclient', managedClient],
	['вебклиент', managedClient], ['webclient', managedClient],
	['мобильныйклиент', managedClient], ['mobileclient', managedClient],
	['мобильноеприложениеклиент', managedClient], ['mobileappclient', managedClient],
	['толстыйклиентуправляемоеприложение', managedClient | server], ['thickclientmanagedapplication', managedClient | server],
	['толстыйклиентобычноеприложение', ordinaryClient | server], ['thickclientordinaryapplication', ordinaryClient | server],
	['мобильноеприложениесервер', server], ['mobileappserver', server],
	['мобильныйавтономныйсервер', server], ['mobilestandaloneserver', server],
	['внешнеесоединение', externalConnection], ['externalconnection', externalConnection],
]);

const clientSide = 1, serverSide = 2, both = clientSide | serverSide;
const sides = [[], ['client'], ['server'], ['client', 'server']] as const;

function methodSides(previous: BslToken | undefined, defaults: number) {
	const directive = previous?.kind === 'annotation' ? /^&\s*([\p{L}_]+)/u.exec(previous.text)?.[1].toLowerCase() : undefined;
	if (directive === undefined) { return defaults; }
	const mask = annotations.get(directive);
	return mask === clients ? clientSide : mask === server ? serverSide : both;
}

type Method = Extract<BslBody, { name: BslToken }>;

export function callSyntax(model: BslModel, module: BslModuleInfo, check: () => void) {
	const { codeTokens: tokens, uri } = model;
	const methods = new Map<BslToken, Method>(), local = new Set<string>();
	for (const body of model.bodies) {
		check();
		if (!('name' in body)) { continue; }
		methods.set(body.headerStart, body);
		local.add(body.name.text.toLowerCase());
	}
	const defaults = ['managedApplication', 'ordinaryApplication'].includes(module.kind) ? clientSide :
		['service', 'session', 'command', 'form'].includes(module.kind) ? serverSide : both;

	const trackContexts = createBranchTracker(all, name => {
		const yes = flags.get(name);
		return yes === undefined ? undefined : [yes, yes === externalConnection ? clientServer : all];
	});
	// A thick client can run on either side in file mode. Keep this coarser mask independent through negations.
	const trackSides = createBranchTracker(both, name => {
		switch (flags.get(name)) {
			case managedClient: return [clientSide, both];
			case server: return [serverSide, both];
			case externalConnection: return [0, both];
		}
	});

	const ordered: BslCallSyntax[] = [];
	const byName = new Map<string, BslCallSyntax[]>();
	let branch = all, possible = both, declaredSides = defaults;
	let method: Method | undefined, caller: BslCallSyntax['caller'];
	let annotation: number | undefined, methodAnnotation: number | undefined;
	for (const [index, token] of tokens.entries()) {
		check();
		if (token.kind === 'preprocessor') {
			branch = trackContexts(token);
			possible = trackSides(token);
			annotation = undefined;
			continue;
		}
		if (token.kind === 'annotation') {
			const name = /^&\s*([\p{L}]+)/u.exec(token.text)?.[1].toLowerCase();
			if (name) { annotation = annotations.get(name) ?? annotation; }
			continue;
		}
		const previous = tokens[index - 1];
		const opening = methods.get(token);
		if (opening) {
			method = opening;
			caller = { name: method.name.text, kind: method.kind };
			methodAnnotation = annotation;
			declaredSides = methodSides(previous?.keyword === 'async' ? tokens[index - 2] : previous, defaults);
		} else if (token === method?.boundary) {
			method = caller = methodAnnotation = undefined;
			declaredSides = defaults;
		}
		if (token.keyword !== 'async') { annotation = undefined; }
		if (token === method?.name || token.kind !== 'word' || token.keyword) { continue; }
		const constructor = previous?.kind === 'word' && /^(?:новый|new)$/iu.test(previous.text);
		if (!constructor && tokens[index + 1]?.text !== '(' || !isNameToken(token)) { continue; }
		const qualified = previous?.text === '.';
		if (!qualified && !constructor && (excludedCallWord(token.text) || excludedNeutralWord(token.text))) { continue; }
		const receiver = qualified && isNameToken(tokens[index - 2]) && tokens[index - 3]?.text !== '.' ? tokens[index - 2] : undefined;
		const name = token.text.toLowerCase();
		const site: BslCallSyntax = {
			callee: token,
			index, kind: constructor ? 'constructor' : qualified ? 'qualified' : 'global',
			calleeName: token.text, ...(receiver && { receiverName: receiver.text }), location: { uri, range: token.range },
			...(caller && { caller }), hasLocalDeclaration: local.has(name),
			branchContexts: contexts[branch], ...(methodAnnotation !== undefined && { annotationContexts: contexts[methodAnnotation] }),
			possibleSides: sides[declaredSides & possible],
		};
		ordered.push(site);
		appendGroup(byName, name, site);
	}
	return { ordered, byName };
}
