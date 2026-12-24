import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { runMdSparrow } from '../../features/metadata/mdSparrowRunner';
import type { TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import { DataReads } from '../../features/codeStyle/sources/metadata/dataReads';
import { MetadataReadCache } from '../../features/codeStyle/sources/metadata/metadataReadCache';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataProvider';
import { FormSourceProvider } from '../../features/codeStyle/sources/forms/formSource';
import { createConfigurationCache, TargetSources } from '../../features/codeStyle/execution/targetSources';
import { runTarget } from '../../features/codeStyle/execution/targetRunner';
import { DataSession } from '../../features/codeStyle/workers/dataSession';
import { allowed, dataRequest, usage, type Payload, type Ref } from '../../features/codeStyle/workers/dataProtocol';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import {objectType,valueType} from '../../features/codeStyle/analysis/metadata/resolveTypes';
import { WorkerRules } from '../../features/codeStyle/workers/workerRules';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { fileUri } from '../../features/codeStyle/sources/project/sourcePaths';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { metadataWriter } from './roleRightsFormats';
import { deferred, effective, environment, token, withFacts, within, type Environment } from './helpers';

const marker = 'MUST_STAY_IN_DATA'.repeat(300);
const bigDto = {
    items: [
        {id:'1', name:'Save', type:'Button', properties:{CommandName:'Form.Command.Store', Visible:'true', Hint:marker}},
        {id:'2', name:'Close', type:'Button', properties:{Visible:'true'}},
        {id:'3', name:'TitleText', type:'InputField', dataPath:'Title'},
        {id:'191', name:'ObjectField', type:'InputField', dataPath:'Объект.Поле'},
        ...Array.from({length:80}, (_,i)=>({id:String(i+4), name:'Other'+i, type:'Label', properties:{Hint:marker}})),
    ],
    attributes:[{name:'Title', type:{types:['xs:string']}, savedData:true}, {name:'Объект',type:{types:['cfg:CatalogObject.Goods']}}],
    parameters:[{name:'NeverSendParameter',key:true}], events:[],
    commands:[{name:'Store'}, {name:'NeverSendCommand', toolTip:marker}], properties:{Title:marker},
};

/** Mock only the Java process boundary: use the real shared Data cache, Form provider and protocol. */
class CountingJava extends MetadataReadCache {
    invocations = 0;
    beforeReturn?: () => Promise<void>;
    async environment() { return {runtime:{java:'fixture',javaVersion:21,jarPath:'fixture.jar'}, stamp:1,support:true,current() {}}; }
    protected watchSupport() {return {dispose() {}};}
    protected run: typeof runMdSparrow = async (_runtime, args) => {
        const params = JSON.parse(await fs.readFile(args[args.indexOf('--params') + 1], 'utf8'));
        assert.equal(params.op, 'cf-form-content-get');
        this.invocations++;
        await this.beforeReturn?.();
        return {exitCode:0,stdout:JSON.stringify(bigDto),stderr:''};
    };
}

async function setup(e: Environment, reads: CountingJava) {
    const write = metadataWriter(e.write, 'designer');
    await write('Configuration','Configuration',1,'<Catalog>Goods</Catalog>');
    await write('Catalog','Goods',2,'<Form>Editor</Form>');
    await e.write('Catalogs/Goods/Forms/Editor.xml','<Form/>');
    const file = await e.write('Catalogs/Goods/Forms/Editor/Ext/Form.xml','<Form/>');
    const metadata = new MetadataSourceProvider(reads, async () => {throw Error('Нельзя читать всё дерево для одной формы');});
    const provider = new FormSourceProvider(metadata, reads);
    const listing = await provider.enumerate(e.project, {files:[fileUri(file)]}, token);
    assert.deepEqual(listing.errors, []);
    assert.equal(listing.targets.length, 1);
    const target = listing.targets[0];
    return {target,provider,file};
}

suite('Task 97: реальные DataSession, Compute runner и Store (Java на границе заменена DTO)', () => {
    test('отборы не умножают Java-чтения; пустой запрос и пустой ответ имеют разные доказательства', async () => {
        const e = await environment();
        const reads = new CountingJava();
        const loader = new WorkerRules();
        const counters: string[][] = [];
        try {
            const { target, provider } = await setup(e, reads);
            const owner = {sourceKey:target.sourceKey,targetKey:'fixture:catalog',kind:'Catalog',name:'Goods',
                fullName:'Catalog.Goods',displayName:'Goods',uri:target.form!.ownerUri!};
            const object = objectType('object',owner);
            let memberCalls = 0;
            // Only the dictionary behind the real RuleContext/Data metadata RPC is substituted.
            const addressReads: Pick<SourceProvider, 'resolveMetadataType'|'readMetadataMembers'> = {
                async resolveMetadataType(_project,_target,d,fileVersion) {
                    assert.ok('types' in d && d.types?.includes('cfg:CatalogObject.Goods'));
                    await fileVersion(owner.uri);
                    return {status:'ready',complete:true,type:valueType(undefined,[object])};
                },
                async readMetadataMembers(_project,_target,_object,_section,fileVersion,_token,_consumer,sel) {
                    assert.ok(sel?.select==='types' && sel.names.some(s=>s.toLowerCase()==='поле'));
                    await fileVersion(owner.uri);
                    memberCalls++;
                    return {status:'ready',select:'types',complete:true,fields:[{name:'поле',complete:true,
                        alternatives:[{state:'present',alternative:object,member:{name:'Поле',aliases:[],kind:'attribute',
                            origin:'fixture',type:valueType(undefined,[{name:'xs:string',key:'xs:string',kind:'primitive'}])}}]}]};
                },
            };
            const source: SourceProvider=Object.assign(Object.create(provider),addressReads);
            const script = fixturePath('codeStyle','task97','form-consumer.cjs');
            const settings = {...effective, area:'forms' as const, category:'reliability' as const};
            const knownRule = 'test-form-slices';
            let sequence = 0;
            async function exercise(mode:string, builtinIds:string[] = []) {
                const flags = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT*(2+builtinIds.length));
                const refs: Ref[] = [
                    {id:knownRule,kind:'module',fingerprint:fingerprint(script),path:script,definitionRevision:1,settings:{...settings,options:{mode}}},
                    ...builtinIds.map(id=>({id,kind:'builtin' as const,definitionRevision:1,settings})),
                ];
                e.store.setRuleRevisions(e.project.key, Object.fromEntries(refs.map(r=>[r.id, settings.revision])));
                const operation = {operationId:++sequence,runId:'forms-'+sequence,projectKey:e.project.key,target,
                    rules:refs.map(allowed), indices:refs.map((_,i)=>i+1), flags};
                const data = new DataSession(operation,e.project,source,createConfigurationCache(),()=>0,async()=>{});
                try {
                    const calls:string[] = []; counters.push(calls);
                    let dispatched: Payload | undefined;
                    const prepared = await data.prepare({type:'prepare',operation,refs,hostIndices:[]},loader,p=>{dispatched=structuredClone(p);});
                    assert.deepEqual(prepared.excluded, []);
                    assert.deepEqual(prepared.prefetched, []);
                    assert.ok(dispatched, 'form task must be delivered without prefetch');
                    const payload = dispatched.task;
                    assert.equal(payload.prefetched.target,undefined);
                    const pairs = await runTarget(payload,refs,ref=>loader.load(ref),token,()=>token,async (id,request)=>{
                        calls.push(request.kind);
                        const reply = structuredClone(await data.request(id,request));
                        if(request.kind==='readFormParts'){
                            const wire=JSON.stringify(reply);
                            assert.ok(!wire.includes(marker)&&!wire.includes('NeverSendParameter'), 'raw Java payload escaped Data');
                            if(request.selection.select.every(p=>p.section==='dataPaths')){
                                assert.ok(!wire.includes('NeverSendCommand') && !wire.includes('Form.Command.Store'));
                            }
                        }
                        return reply;
                    });
                    const receipt = await data.finish(pairs.map(usage));
                    assert.deepEqual(receipt.proofs.map(p=>p.error), refs.map(()=>undefined));
                    for(const [i,pair] of pairs.entries()){
                        assert.equal(pair.status,'completed',JSON.stringify(pair.error));
                        const proof=receipt.proofs[i];
                        if(pair.ruleId==='form-data-path-missing-member') {
                            assert.ok(proof.dependencies.some(d=>d.uri===canonicalFileUri(owner.uri)),JSON.stringify(proof.dependencies));
                        } else { assert.ok(!proof.dependencies.some(d=>d.uri===canonicalFileUri(owner.uri)),'another rule did not read owner metadata'); }
                        const ticket=withFacts({...e.store.ticket({runId:operation.runId,sequence,project:e.project,projectKey:e.project.key,
                            ruleId:pair.ruleId,ruleDefinitionRevision:1,area:settings.area,category:settings.category,severity:settings.severity,
                            target,settingsRevision:settings.revision,sourceVersion:pair.sourceVersion,cancellation:token}),
                            dependencies:proof.dependencies},e.store);
                        assert.equal(await e.store.commit(ticket,pair.issues),true);
                    }
                    return pairs;
                } finally { data.dispose(); }
            }
            for(const mode of ['empty','none']){
                assert.deepEqual((await exercise(mode))[0].usedInputs, []);
                assert.deepEqual(counters.at(-1),[]);
                assert.equal(reads.invocations,0);
            }
            assert.deepEqual((await exercise('miss'))[0].usedInputs,['target']);
            assert.deepEqual(counters.at(-1), ['readFormParts']);
            assert.equal(reads.invocations,1);
            assert.deepEqual((await exercise('batch'))[0].usedInputs,['target']);
            assert.deepEqual(counters.at(-1), ['readFormParts']);
            assert.equal(reads.invocations,1);
            // Two independent built-ins + a user script share one cached full form.
            const pairs=await exercise('batch',['form-command-handler-binding','form-data-path-missing-member']);
            assert.ok(pairs.every(p=>p.usedInputs.includes('target')));
            assert.equal(memberCalls,1,'Объект.Поле must reach the existing metadata API');
            const paths=pairs.find(p=>p.ruleId==='form-data-path-missing-member')!;
            assert.ok(paths.usedMetadataReads?.length);
            assert.deepEqual(paths.issues,[]);
            assert.equal(counters.at(-1)?.filter(k=>k==='readFormParts').length,3);
            assert.equal(reads.invocations,1);
        } finally { reads.dispose(); await e.cleanup(); }
    });

    test('ошибочная выборка и BSL-цель не вызывают Data или Java', async () => {
        const e=await environment(), reads=new CountingJava();
        try {
            const {target} = await setup(e,reads);
            const script=fixturePath('codeStyle','task97','form-consumer.cjs');
            const loader=new WorkerRules();
            for(const [descriptor,mode,code] of [
                [e.target,'batch','unsupportedSource'], [target,'invalid','ruleCheckFailed'],
            ] as const) {
                const refs:Ref[]=[{id:'test-form-slices',kind:'module',path:script,fingerprint:fingerprint(script),definitionRevision:1,settings:{...effective,options:{mode}}}];
                const result=await runTarget({project:e.project,target:descriptor,targetUri:descriptor.uri,sourceVersion:descriptor.sourceVersion!,prefetched:{}},
                    refs, r=>loader.load(r),token,()=>token,async()=>{throw Error('Не должно быть Data request');});
                assert.equal(result[0].error?.code,code);
                assert.deepEqual(result[0].usedInputs,[]);
            }
            assert.equal(reads.invocations,0);
        } finally {reads.dispose();await e.cleanup();}
    });
    test('отмена одного запроса не прерывает чтение для второго; изменение версии во время чтения отбрасывается', async () => {
        const e = await environment();
        const reads = new CountingJava();
        try {
            const {target, provider, file} = await setup(e, reads);
            const ids = ['form-command-handler-binding', 'form-data-path-missing-member'];
            const flags = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
            const createSession = (id: number) => new DataSession({
                operationId:id, runId:'race-'+id, projectKey:e.project.key, target, indices:[1,2], flags:flags.buffer as SharedArrayBuffer,
                rules:ids.map(key=>({id:key,definitionRevision:1,settingsRevision:'r1'})),
            }, e.project, provider, createConfigurationCache(), () => 0, async()=>{});
            const request = {kind:'readFormParts',selection:{select:[{section:'commands',fields:[]}]}} as const;
            const a = createSession(1);
            const entered=deferred<void>(), release=deferred<void>();
            reads.beforeReturn = async () => { entered.resolve(); await release.promise; };
            try {
                const one = a.request(ids[0],request);
                const two = a.request(ids[1],request);
                const rejected=assert.rejects(one, {code:'cancelled'});
                await within(entered.promise);
                Atomics.store(flags,1,1); a.refresh(); release.resolve();
                await rejected; await two;
                assert.equal(reads.invocations, 1);
            } finally { release.resolve(); a.dispose(); }
            // Force a cache miss without changing the descriptor yet.
            reads.forgetProject(e.project.key);
            Atomics.store(flags,1,0);
            const b=createSession(2), inside=deferred<void>(), finish=deferred<void>();
            reads.beforeReturn = async()=>{inside.resolve(); await finish.promise;};
            try {
                const pending=b.request(ids[1],request);
                const stale=assert.rejects(pending,{code:'staleSource'});
                await within(inside.promise);
                await fs.writeFile(file,'<Form><!-- new saved revision --></Form>');
                reads.fileChanged(file,false); finish.resolve();
                await stale;
                assert.equal(reads.invocations,2);
            } finally {finish.resolve(); b.dispose();}
        } finally {reads.dispose();await e.cleanup();}
    });
});

suite('Task 97: реальный MD-Sparrow на пути Data', () => {
	test('два встроенных правила делят чтение CFE и учитывают принадлежность из дескриптора', async function () {
		const jarPath = process.env.MD_SPARROW_JAR;
		if (!jarPath) { this.skip(); return; }
		this.timeout(30_000);
		const e = await environment();
		const reads = new class extends DataReads {
			readonly calls: string[] = [];
			readonly belonging: string[] = [];
			override async read(...args: Parameters<DataReads['read']>) {
				const result = await super.read(...args);
				const { op } = args[2];
				assert.equal(result.exitCode, 0, result.stderr);
				this.calls.push(op);
				if (op === 'cf-md-object-get') {
					this.belonging.push(JSON.parse(result.stdout).objectBelonging);
				}
				return result;
			}
		}(async () => {});
		try {
			const dir = path.join(e.dir, 'extension');
			e.project.layout.extensions = [{ dir, name: 'Forms97', format: 'designer', isExtension: true }];
			const write = metadataWriter((file, text) => e.write('extension/' + file, text), 'designer');
			await write('Configuration', 'Configuration', 1, '<CommonForm>OwnForm</CommonForm><CommonForm>AdoptedForm</CommonForm>',
				'<ObjectBelonging>Adopted</ObjectBelonging>');
			reads.set(e.project.key, { runtime: { java: process.env.MD_SPARROW_JAVA ?? 'java', javaVersion: 25, jarPath },
				stamp: 1, support: true, storage: e.root });
			const metadata = new MetadataSourceProvider(reads, async () => { throw Error('Форма не требует чтения дерева метаданных'); });
			const provider = new FormSourceProvider(metadata, reads);
			const body = (await fs.readFile(fixturePath('codeStyle', 'task97', 'designer', 'Form.xml'), 'utf8'))
				.replace('<DataPath>Title</DataPath>', '<DataPath>DeletedTitle</DataPath>');
			const settings = { ...effective, area: 'forms' as const, category: 'reliability' as const };
			const refs: Ref[] = ['form-command-handler-binding', 'form-data-path-missing-member']
				.map(id => ({ id, kind: 'builtin', definitionRevision: 1, settings }));
			const loader = new WorkerRules();
			let sequence = 0;
			async function run(target: TargetDescriptor) {
				const operation = { operationId: ++sequence, runId: 'real-form-' + sequence, projectKey: e.project.key, target,
					rules: refs.map(allowed), indices: [1, 2], flags: new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT) };
				const configurations = createConfigurationCache();
				const host = new TargetSources(e.project, target, provider, () => 0, configurations);
				const session = new DataSession(operation, e.project, provider, configurations, () => 0, async () => {});
				try {
					let payload: Payload | undefined;
					const prepared = await session.prepare({ type: 'prepare', operation, refs, hostIndices: [] }, loader, value => {
						payload = structuredClone(value);
					});
					assert.deepEqual(prepared.excluded, []);
					assert.ok(payload);
					const sections: string[] = [];
					const pairs = await runTarget(payload.task, refs, ref => loader.load(ref), token, () => token, async (id, request) => {
						if (request.kind === 'readFormParts') { sections.push(...request.selection.select.map(part => part.section)); }
						return structuredClone(await (dataRequest(target.sourceKind, request)
							? session.request(id, request) : host.request(request, token, token, id)));
					});
					assert.deepEqual(sections.sort(), ['bindings', 'dataPaths']);
					const receipt = await session.finish(pairs.map(usage));
					assert.deepEqual(receipt.proofs.map(proof => proof.error), [undefined, undefined]);
					for (const pair of pairs) {
						assert.equal(pair.status, 'completed', JSON.stringify(pair.error));
						assert.ok(pair.usedInputs.includes('target'));
					}
					return pairs;
				} finally { session.dispose(); }
			}
			for (const [index, belonging] of ['Own', 'Adopted'].entries()) {
				const name = belonging + 'Form';
				await write('CommonForm', name, index + 2, '', `<FormType>Managed</FormType><ObjectBelonging>${belonging}</ObjectBelonging>`);
				const file = await e.write(`extension/CommonForms/${name}/Ext/Form.xml`, body);
				const { targets, errors } = await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
				assert.deepEqual(errors, []);
				assert.equal(targets.length, 1);
				const callsBefore = reads.calls.length;
				const pairs = await run(targets[0]);
				assert.deepEqual(reads.calls.slice(callsBefore), ['cf-form-content-get', 'cf-md-object-get']);
				assert.equal(reads.belonging.at(-1), belonging);
				assert.deepEqual(pairs.map(pair => pair.issues.length), belonging === 'Own' ? [2, 1] : [0, 0]);
				if (belonging === 'Adopted') {
					assert.ok(pairs.every(pair => pair.unchecked?.some(reason => reason.code === 'form-fact-unknown')));
				}
				const repeated = await run(targets[0]);
				assert.deepEqual(repeated.map(pair => [pair.issues, pair.unchecked]), pairs.map(pair => [pair.issues, pair.unchecked]));
				assert.equal(reads.calls.length, callsBefore + 2, 'Новая операция на том же входе использует общий кэш');
			}
		} finally {
			await reads.stop('now');
			reads.dispose();
			await e.cleanup();
		}
	});
});
