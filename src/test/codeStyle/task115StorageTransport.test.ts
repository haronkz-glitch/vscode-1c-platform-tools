import * as assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import type { MetadataStorageReadResult, MetadataStorageSelection } from '../../features/codeStyle/contracts/metadata';
import type { SourceRequest } from '../../features/codeStyle/core/requests/targetData';
import { metadataRequestKey } from '../../features/codeStyle/core/requests/metadataRequest';
import { TargetMetadata } from '../../features/codeStyle/ruleApi/metadataApi';
import { validRequest } from '../../features/codeStyle/workers/workerProtocol';

suite('Code Style #115 C10: tagged metadataProperties transport',()=>{
	test('guard, ключ канонической выборки, замороженный ответ и legacy selection',async()=>{
		const object={sourceKey:'source',targetKey:'target',view:'local' as const};
		const ref={...object,kind:'InformationRegister',name:'R',fullName:'InformationRegister.R',displayName:'R',uri:'file:///R.mdo'};
		const target={...ref,sourceKind:'metadata' as const,objectType:'InformationRegister'};
		const selected={dimensions:{names:['Склад','СКЛАД'],fields:['position','indexing','position']},additionalIndexes:{leadingFields:['СКЛАД']}} as const;
		const canonical={dimensions:{names:['склад'],fields:['indexing','position']},additionalIndexes:{leadingFields:['склад']}} as const;
		const tagged={kind:'readMetadataProperties',object,selection:{storageStructure:selected}} as const;
		const legacy={kind:'readMetadataProperties',object,selection:{select:['register.writeMode']}} as const;
		assert.equal(validRequest(tagged),true);
		assert.equal(validRequest(legacy),true);
		assert.equal(metadataRequestKey(tagged),metadataRequestKey({...tagged,selection:{storageStructure:canonical}}));
		assert.notEqual(metadataRequestKey(tagged),metadataRequestKey(legacy));
		for(const candidate of [
			{...tagged,selection:{...tagged.selection,select:['register.writeMode']}},
			{...tagged,object:'InformationRegister.R'},
			{...tagged,selection:{storageStructure:{dimensions:{names:['Склад'],fields:['unknown']}}}},
			{...tagged,selection:{storageStructure:{unknown:[]}}},
			{...tagged,selection:{storageStructure:{dimensions:{names:Array(1),fields:['position']}}}},
			{...legacy,selection:{select:['wrong.path']}},
		]){assert.equal(validRequest(candidate as SourceRequest),false);}
		const raw:MetadataStorageReadResult={status:'ready',object:ref,complete:true,properties:{
			kind:'InformationRegister',internalName:'R',dimensions:[{name:'Склад',position:1,indexing:'DONT_INDEX'}],
			additionalIndexes:{complete:true,declarations:[]},
		}};
		const requests:SourceRequest[]=[];
		const metadata=new TargetMetadata(target,async(_,request)=>{
			requests.push(request);assert.ok(validRequest(request));
			if(request.kind==='readMetadataProperties'&&request.selection&&'storageStructure' in request.selection){
				return structuredClone(raw);
			}
			return {status:'ready',object:ref,complete:true,properties:{register:{writeMode:'INDEPENDENT'}}};
		});
		const used=new Set<string>(),api=metadata.forRule('one',used,new Set(),()=>{},p=>p,true);
		for(const empty of [{},{dimensions:{names:[],fields:['indexing']}},{additionalIndexes:{leadingFields:[]}},
			{register:[]},{dimensions:{names:['Склад'],fields:[]}}] as MetadataStorageSelection[]){
			assert.equal((await api.storageStructure(object,empty)).status,'skipped');
		}
		assert.equal((await api.storageStructure('InformationRegister.R',selected)).status,'skipped');
		assert.equal((await api.storageStructure(object,{unknown:true} as MetadataStorageSelection)).status,'skipped');
		assert.equal(requests.length,0);
		const own={...target,objectBelonging:'Own',metadata:{configurationFile:'/C.xml',objectFile:'/R.mdo',targetVersion:'1',schemaSupported:true}};
		const ownApi=new TargetMetadata(own,async()=>assert.fail('Empty selection must not read')).forRule('own',new Set(),new Set(),()=>{},p=>p,true);
		const noRead=await ownApi.storageStructure(object,{dimensions:{names:[],fields:['indexing']},register:[],additionalIndexes:{leadingFields:[]}});
		assert.ok(noRead.status==='ready'&&noRead.complete);
		assert.deepEqual(noRead.properties,{kind:'InformationRegister',internalName:'R',dimensions:[],register:{},additionalIndexes:{declarations:[],complete:true}});
		const result=await api.storageStructure(object,selected);
		assert.deepEqual(result,raw);
		assert.ok(result.status==='ready'&&Object.isFrozen(result.properties?.dimensions?.[0]));
		assert.strictEqual(await api.storageStructure(object,canonical),result);
		const realm=runInNewContext('({dimensions:{names:["Склад"],fields:["position","indexing"]},additionalIndexes:{leadingFields:["Склад"]}})') as MetadataStorageSelection;
		assert.strictEqual(await api.storageStructure(object,realm),result);
		assert.equal((await api.storageStructure(object,new Date() as MetadataStorageSelection)).status,'skipped');
		assert.deepEqual(requests,[{...tagged,selection:{storageStructure:canonical}}]);
		assert.equal((await api.properties(object,legacy.selection)).status,'ready');
		assert.deepEqual(requests[1],legacy);
		assert.equal(used.size,2);
	});
});
