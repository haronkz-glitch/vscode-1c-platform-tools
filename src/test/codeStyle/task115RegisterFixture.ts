import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { metadataWriter } from './roleRightsFormats';

export type Format115 = 'designer'|'edt';
const uuid = (n:number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');

export async function registerFixture115(format:Format115) {
	const files:Record<string,string>={}, designer=format==='designer';
	const write=metadataWriter(async(name,data='')=>{files[name]=data;return name;},format);
	const item=(kind:string,name:string,n:number,indexed=false,master?:boolean)=>{
		const indexing=indexed?'Index':'DontIndex';
		if(designer){
			return '<'+kind+' uuid="'+uuid(n)+'"><Properties><Name>'+name+'</Name>'+
				'<Type><v8:Type>xs:string</v8:Type></Type><Indexing>'+indexing+'</Indexing>'+
				(master===undefined?'':'<Master>'+master+'</Master>')+'<MainFilter>true</MainFilter></Properties></'+kind+'>';
		}
		const tag=kind[0].toLowerCase()+kind.slice(1)+'s';
		return '<'+tag+' uuid="'+uuid(n)+'"><name>'+name+'</name><type><types>String</types></type>'+
			(indexed?'<indexing>Index</indexing>':'')+(master===undefined?'':'<master>'+master+'</master>')+
			'<mainFilter>true</mainFilter></'+tag+'>';
	};
	const properties=(values:Record<string,string>)=>Object.entries(values).map(([name,value])=>{
		const tag=designer?name:name[0].toLowerCase()+name.slice(1);
		return '<'+tag+'>'+value+'</'+tag+'>';
	}).join('');
	const specs=[['AccumulationRegister','Movements'],['AccumulationRegister','Other'],['InformationRegister','Prices']] as const;
	await write('Configuration','Configuration',1,specs.map(([kind,name])=>designer?
		'<'+kind+'>'+name+'</'+kind+'>':'<'+kind[0].toLowerCase()+kind.slice(1)+'s>'+
		kind+'.'+name+'</'+kind[0].toLowerCase()+kind.slice(1)+'s>').join(''));
	const mov=await write('AccumulationRegister','Movements',2,
		item('Dimension','Склад',20)+item('Dimension','Организация',21,true)+item('Attribute','Подразделение',22),
		properties({RegisterType:'Balance'}));
	const other=await write('AccumulationRegister','Other',3,item('Dimension','Товар',30),properties({RegisterType:'Turnovers'}));
	const prices=await write('InformationRegister','Prices',4,
		item('Dimension','Организация',40,false,false)+item('Dimension','Склад',41,false,designer?false:undefined)+
		item('Dimension','Подразделение',42,false,true)+item('Resource','СтруктурноеПодразделение',43),
		properties({WriteMode:'Independent',InformationRegisterPeriodicity:'Nonperiodical'}));
	const prefix=designer?'':'src/';
	const sidecar=(kind:string,name:string)=>prefix+kind+'s/'+name+'/'+(designer?'Ext/AdditionalIndexes.xml':'AdditionalIndexes.aindex');
	function indexXml(kind:string,name:string,leading:string[],included:string[]=[]){
		const table=kind+'.'+name;
		return designer?'<AdditionalIndexes xmlns="http://v8.1c.ru/8.3/xcf/extrnprops" version="2.20">'+
			'<AdditionalIndex id="'+uuid(99)+'"><Name>TestIndex</Name><Table>'+table+'</Table><IndexedFields>'+
			leading.map(field=>'<Field>'+field+'</Field>').join('')+'</IndexedFields><AdditionalFields>'+
			included.map(field=>'<Field>'+field+'</Field>').join('')+'</AdditionalFields></AdditionalIndex></AdditionalIndexes>':
			'<aindex:AdditionalIndexes xmlns:aindex="http://g5.1c.ru/v8/dt/md/aindex"><indexes><id>'+uuid(99)+
			'</id><name>TestIndex</name><table>'+table+'</table>'+leading.map(field=>'<indexedFields><path>'+field+'</path></indexedFields>').join('')+
			included.map(field=>'<additionalFields><path>'+field+'</path></additionalFields>').join('')+'</indexes></aindex:AdditionalIndexes>';
	}
	return {files,mov,other,prices,movSide:sidecar('AccumulationRegister','Movements'),pricesSide:sidecar('InformationRegister','Prices'),indexXml};
}

/** Seed the *normal* release cache only from the verified shipped binary, not a fabricated runtime tag/DTO. */
export async function verifiedJar115(storage:string,jar:string){
	const hash=createHash('sha256').update(await fs.readFile(jar)).digest('hex');
	assert.equal(hash,'4d1ff2bb9fa8ce4190ce67b69b6c3c1f001042455655b968a7f9558e1d907981','MD_SPARROW_JAR is not the pinned v0.8.0-rev.1 release');
	const base=path.join(storage,'md-sparrow'),tag='v0.8.0-rev.1',assetName='md-sparrow-0.8.0-rev.1-all.jar';
	const dir=path.join(base,tag);
	await fs.mkdir(dir,{recursive:true});
	const assetPath=path.join(dir,assetName);
	await fs.copyFile(jar,assetPath);
	await fs.writeFile(path.join(base,'.jar-info.json'),JSON.stringify({tag,assetPath,assetName}));
}
