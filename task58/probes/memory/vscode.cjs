const {fileURLToPath,pathToFileURL}=require('node:url');
class CancellationTokenSource{
 constructor(){const listeners=new Set();this.token={listeners,isCancellationRequested:false,onCancellationRequested:f=>{listeners.add(f);return {dispose:()=>listeners.delete(f)}}};}
 cancel(){this.token.isCancellationRequested=true;for(const f of this.token.listeners)f();}
 dispose(){this.token.listeners.clear();}
}
class EventEmitter {event=()=>({dispose(){}});fire(){}dispose(){}}
class MarkdownString {value='';appendText(s){this.value+=s;return this;}appendMarkdown(s){return this.appendText(s);}}
class Uri {static parse(s){return {scheme:'file',fsPath:fileURLToPath(s)}}static file(s){return pathToFileURL(s)}}
module.exports={CancellationTokenSource,EventEmitter,MarkdownString,Uri,workspace:{getWorkspaceFolder(){},asRelativePath:u=>u.fsPath},TreeItem:class{},TreeItemCollapsibleState:{None:0,Collapsed:1},Range:class{},ThemeColor:class{},ThemeIcon:class{}};