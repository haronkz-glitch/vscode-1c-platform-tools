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
import { FormReadAhead } from '../../features/codeStyle/execution/formModelInput';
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
    dto = bigDto;
    error?: string;
    async environment() { return {runtime:{java:'fixture',javaVersion:21,jarPath:'fixture.jar'}, stamp:1,support:true,current() {}}; }
    protected watchSupport() {return {dispose() {}};}
    protected run: typeof runMdSparrow = async (_runtime, args) => {
        const params = JSON.parse(await fs.readFile(args[args.indexOf('--params') + 1], 'utf8'));
        assert.equal(params.op, 'cf-form-content-get');
        this.invocations++;
        await this.beforeReturn?.();
        return this.error ? {exitCode:1,stdout:'',stderr:this.error} : {exitCode:0,stdout:JSON.stringify(this.dto),stderr:''};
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

const bindings = 'form-command-handler-binding';
const dataPaths = 'form-data-path-missing-member';
const conditional = 'form-context-assignment-conflict';
const formParts = { kind: 'readFormParts', selection: { select: [{ section: 'commands' }] } } as const;
const emptyModule = 'Процедура Test()\nКонецПроцедуры\n';

function preparedForm(e: Environment, provider: FormSourceProvider, target: TargetDescriptor, ids: string[],
    operationId = 1, ahead?: FormReadAhead) {
    const settings = { ...effective, area: 'forms', category: 'reliability' } as const;
    const refs: Ref[] = ids.map(id => ({ id, kind: 'builtin', definitionRevision: 1, settings }));
    const flags = new Int32Array(new SharedArrayBuffer((ids.length + 1) * Int32Array.BYTES_PER_ELEMENT));
    const operation = { operationId, runId: 'form-' + operationId, projectKey: e.project.key, target,
        rules: refs.map(allowed), indices: refs.map((_, i) => i + 1), flags: flags.buffer as SharedArrayBuffer };
    const configurations = createConfigurationCache();
    const session = new DataSession(operation, e.project, provider, configurations, () => 0, async () => {}, ahead);
    const host = new TargetSources(e.project, target, provider, () => 0, configurations);
    const loader = new WorkerRules();
    return { session, flags, host, loader, async prepare() {
        let payload: Payload | undefined;
        const prepared = await within(session.prepare({ type: 'prepare', operation, refs }, loader, value => { payload = value; }));
        assert.deepEqual(prepared.excluded, []);
        assert.deepEqual(prepared.prefetched, []);
        assert.ok(payload);
        assert.equal(prepared.files.length, 2);
        return payload.task;
    } };
}

function holdJava(reads: CountingJava) {
    const started = deferred<void>(), release = deferred<void>();
    reads.beforeReturn = async () => { started.resolve(); await release.promise; };
    return { started, release };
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
                    const prepared = await data.prepare({type:'prepare',operation,refs},loader,p=>{dispatched=structuredClone(p);});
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

suite('#125: подготовка модели формы в Data', () => {
    for (const { id, section, early } of [
        { id: bindings, section: 'bindings', early: true },
        { id: dataPaths, section: 'dataPaths', early: true },
        { id: bindings, section: 'bindings', early: false },
    ]) {
        test(`${section}: чтение модуля завершается при удержании Java, опережение ${early}`, async () => {
            const e = await environment(), reads = new CountingJava();
            reads.dto = { ...bigDto, items: bigDto.items.slice(0, 3) };
            const { started, release } = holdJava(reads);
            const occupied = deferred<void>(), ahead = new FormReadAhead();
            if (!early) { ahead.start(() => occupied.promise); }
            let session: DataSession | undefined, run: ReturnType<typeof runTarget> | undefined;
            try {
                await e.write('Catalogs/Goods/Forms/Editor/Ext/Form/Module.bsl', emptyModule);
                const { target, provider } = await setup(e, reads);
                const form = preparedForm(e, provider, target, [conditional, id], 1, ahead);
                session = form.session;
                const payload = await form.prepare();
                if (early) { await within(started.promise); }
                const requested = deferred<void>();
                const sequence: string[] = [];
                run = runTarget(payload, payload.rules, rule => form.loader.load(rule), token, () => token, async (reader, request) => {
                    if (dataRequest(target.sourceKind, request)) {
                        if (request.kind === 'readFormParts') {
                            assert.equal(reader, id);
                            assert.deepEqual(request.selection.select.map(part => part.section), [section]);
                            assert.equal(reads.invocations, Number(early));
                            sequence.push('form:' + reader);
                            requested.resolve();
                        }
                        return form.session.request(reader, request);
                    }
                    const response = await form.host.request(request, token, token, reader);
                    if (request.kind === 'readRelated') { sequence.push('module:' + reader); }
                    return response;
                });
                await within(Promise.race([requested.promise, run.then(pairs => assert.fail(JSON.stringify(pairs)))]));
                await within(started.promise);
                assert.equal(sequence[0], 'module:' + conditional);
                release.resolve();
                const pairs = await within(run);
                assert.deepEqual(pairs.map(pair => [pair.ruleId, pair.status, pair.error?.message]),
                    [[conditional, 'completed', undefined], [id, 'completed', undefined]]);
                const receipt = await form.session.finish(pairs.map(usage));
                const configuration = canonicalFileUri(fileUri(path.join(e.dir, 'Configuration.xml')));
                const descriptor = canonicalFileUri(target.form!.descriptorUri);
                assert.deepEqual(receipt.proofs.map(proof => [proof.usage.ruleId, proof.error, proof.dependencies.map(dep => dep.uri).sort()]),
                    [[conditional, undefined, [configuration]], [id, undefined, [configuration, descriptor].sort()]]);
                assert.equal(reads.invocations, 1);
            } finally {
                occupied.resolve();
                release.resolve();
                await run?.catch(() => {});
                session?.dispose();
                reads.dispose();
                await e.cleanup();
            }
        });
    }

    test('условное правило ленивое, отказ подготовки получает только фактический читатель', async () => {
        const e = await environment(), reads = new CountingJava();
        const { started, release } = holdJava(reads);
        reads.error = 'Java fixture read failed';
        const sessions: DataSession[] = [];
        try {
            const { target, provider } = await setup(e, reads);
            const lazy = preparedForm(e, provider, target, [conditional]);
            sessions.push(lazy.session);
            await lazy.prepare();
            assert.equal(reads.invocations, 0);
            assert.deepEqual((await lazy.session.finish([])).proofs, []);
            const required = preparedForm(e, provider, target, [bindings, conditional], 2);
            sessions.push(required.session);
            await required.prepare();
            await within(started.promise);
            release.resolve();
            await assert.rejects(required.session.request(bindings, formParts), { code: 'sourceReadFailed', message: reads.error });
            await required.session.request(conditional, { kind: 'readTarget' });
            assert.equal(reads.invocations, 1);
        } finally {
            release.resolve();
            for (const session of sessions) { session.dispose(); }
            reads.dispose();
            await e.cleanup();
        }
    });

    test('отмена одного правила сохраняет подготовленную модель для другого', async () => {
        const e = await environment(), reads = new CountingJava();
        const { started, release } = holdJava(reads);
        let session: DataSession | undefined;
        let pending: Promise<unknown>[] = [];
        try {
            const { target, provider } = await setup(e, reads);
            const form = preparedForm(e, provider, target, [bindings, dataPaths]);
            session = form.session;
            await form.prepare();
            await within(started.promise);
            const first = assert.rejects(session.request(bindings, formParts), { code: 'cancelled' });
            const second = session.request(dataPaths, formParts);
            pending = [first, second];
            const both = Promise.all(pending);
            Atomics.store(form.flags, 1, 1);
            session.refresh();
            release.resolve();
            await within(both);
            assert.equal(reads.invocations, 1);
        } finally {
            release.resolve();
            await Promise.allSettled(pending);
            session?.dispose();
            reads.dispose();
            await e.cleanup();
        }
    });

    test('после отмены всех читателей сосед завершает обычное чтение до возврата Java', async () => {
        const e = await environment(), reads = new CountingJava(), ahead = new FormReadAhead();
        const started = deferred<void>(), release = deferred<void>(), terminal = deferred<void>(), cancelled = deferred<void>();
        const sessions: DataSession[] = [];
        reads.beforeReturn = async () => {
            if (reads.invocations !== 1) { return; }
            started.resolve();
            await release.promise;
            terminal.resolve();
        };
        let observed = false;
        try {
            const { target, provider } = await setup(e, reads);
            await e.write('Catalogs/Goods/Forms/Neighbor.xml', '<Form/>');
            const file = await e.write('Catalogs/Goods/Forms/Neighbor/Ext/Form.xml', '<Form/>');
            const { targets, errors } = await provider.enumerate(e.project, { files: [fileUri(file)] }, token);
            assert.deepEqual(errors, []);
            assert.equal(targets.length, 1);
            const read = provider.readFormModel.bind(provider);
            provider.readFormModel = async (...args) => {
                if (!args[3]) { return read(...args); }
                assert.equal(args[1].targetKey, target.targetKey);
                const sub = args[2].onCancellationRequested(() => cancelled.resolve());
                try { return await read(...args); } finally { sub.dispose(); }
            };
            const abandoned = preparedForm(e, provider, target, [bindings, dataPaths, conditional], 1, ahead);
            const neighbor = preparedForm(e, provider, targets[0], [bindings], 2, ahead);
            sessions.push(abandoned.session, neighbor.session);
            await abandoned.prepare();
            await within(started.promise);
            observed = true;
            Atomics.store(abandoned.flags, 1, 1);
            Atomics.store(abandoned.flags, 2, 1);
            abandoned.session.refresh();
            await within(cancelled.promise);
            await abandoned.session.request(conditional, { kind: 'readTarget' });
            const receipt = await within(abandoned.session.finish([{ ...abandoned.session.operation.rules[2],
                ruleId: conditional, status: 'completed', usedInputs: ['target'] }]));
            assert.deepEqual(receipt.proofs.map(proof => [proof.error, proof.dependencies.map(dep => dep.uri)]),
                [[undefined, [canonicalFileUri(fileUri(path.join(e.dir, 'Configuration.xml')))]]]);
            await neighbor.prepare();
            assert.equal(reads.invocations, 1);
            await within(neighbor.session.request(bindings, formParts));
            assert.equal(reads.invocations, 2);
        } finally {
            release.resolve();
            if (observed) { await within(terminal.promise); }
            for (const session of sessions) { session.dispose(); }
            reads.dispose();
            await e.cleanup();
        }
    });

    test('невостребованный промах не заполняет кэш, готовая запись оставляет раннее место свободным', async () => {
        const e = await environment(), reads = new CountingJava();
        const sessions: DataSession[] = [];
        try {
            const { target, provider } = await setup(e, reads);
            const ready = deferred<void>();
            let earlyReads = 0;
            const read = provider.readFormModel.bind(provider);
            provider.readFormModel = async (...args) => {
                if (args[3]) { earlyReads++; }
                const model = await read(...args);
                if (args[3]) { ready.resolve(); }
                return model;
            };
            async function session(id: string, ahead?: FormReadAhead) {
                const run = preparedForm(e, provider, target, [id], sessions.length + 1, ahead);
                sessions.push(run.session);
                await run.prepare();
                return run.session;
            }
            const abandonedMiss = await session(bindings);
            await within(ready.promise);
            await within(abandonedMiss.finish([]));
            assert.equal(reads.invocations, 1);

            const demand = await session(conditional);
            await within(demand.request(conditional, formParts));
            assert.equal(reads.invocations, 2);

            const ahead = new FormReadAhead();
            const warm = await session(bindings, ahead);
            assert.equal(await ahead.start(async () => true), true, 'готовая запись не занимает раннее место');
            await within(warm.finish([]));
            const repeated = await session(conditional);
            await within(repeated.request(conditional, formParts));
            assert.equal(earlyReads, 1);
            assert.equal(reads.invocations, 2);
        } finally {
            for (const session of sessions) { session.dispose(); }
            reads.dispose();
            await e.cleanup();
        }
    });

    for (const present of [true, false]) {
        test(`первый запрос отвергает подготовленную модель после ${present ? 'изменения' : 'появления'} дескриптора`, async () => {
            const e = await environment(), reads = new CountingJava();
            let session: DataSession | undefined;
            try {
                const { target, provider } = await setup(e, reads);
                const name = 'Catalogs/Goods/Forms/Editor.xml';
                if (!present) { await fs.unlink(path.join(e.dir, name)); }
                const ready = deferred<void>();
                const read = provider.readFormModel.bind(provider);
                provider.readFormModel = async (...args) => {
                    const model = await read(...args);
                    ready.resolve();
                    return model;
                };
                const form = preparedForm(e, provider, target, [bindings]);
                session = form.session;
                await form.prepare();
                await within(ready.promise);
                await e.write(name, '<Form><!-- changed after model preparation --></Form>');
                await assert.rejects(session.request(bindings, formParts), { code: 'staleSource' });
                assert.equal(reads.invocations, 1);
            } finally { session?.dispose(); reads.dispose(); await e.cleanup(); }
        });
    }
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
					const prepared = await session.prepare({ type: 'prepare', operation, refs }, loader, value => {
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
