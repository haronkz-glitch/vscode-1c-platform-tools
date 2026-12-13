const rows=['52b0645','5328d9e','a506db9','50c9034'].map(rev=>[1,2,3].map(n=>require('./'+rev+'-'+n+'.json')));
const median=v=>v.toSorted((a,b)=>a-b)[1];
for(const group of rows){
 const rev=group[0].rev;
 const first=group[0].rows;
 const line=r=>JSON.stringify(r.rows.map(t=>t.alive));
 if(!group.every(g=>line(g)===line(group[0])))console.log('DIFF',rev);
 console.log(rev,group[0].stats,group[0].node,group[0].v8);
 console.log(first.filter(t=>t.alive&&Object.keys(t.alive).length).map(t=>JSON.stringify(t.alive)).join(' '));
 const seq=['syntax','opt0','opt1','opt2','opt3','opt4','qDrop','ready','replaced','cleared','files','forgot','expanded','collapse','hidden','dispose','oneLeft','lastLeft','readerSettled'];
 for(const stage of seq){
 const base=stage==='syntax'||stage.startsWith('opt')||stage==='qDrop'?'q0':['ready','replaced','cleared'].includes(stage)?'shared0':['files','forgot'].includes(stage)?'file0':['expanded','collapse','hidden','dispose'].includes(stage)?'ui0':'pending';
 const value=(g,k)=>g.rows.find(t=>t.stage===k).heapUsed;
 const delta=group.map(g=>(value(g,stage)-value(g,base))/1048576);
 console.log(stage,median(delta).toFixed(3),'['+Math.min(...delta).toFixed(3)+','+Math.max(...delta).toFixed(3)+']');
 }
}