import assert from 'node:assert/strict';
import {mountPilotUi,browserUiSource} from './pilot-owner-ui.mjs';
let count=0;
const check=async(name,f)=>{await f();count++;console.log(name+': PASS');};
function deferred(){let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}}
class Element{
 constructor(){this.children=[];this.textContent='';this.hidden=false;this.disabled=false;this.value='';}
 replaceChildren(){this.children=[];}
 append(...xs){this.children.push(...xs);}
}
function h(path='/'){
 const els=Object.fromEntries(['status','results','next','list','q','searchButton','detail','logout','search','login'].map(k=>[k,new Element()]));
 const handlers={},requests=[],copies=[];const document={getElementById:k=>els[k],createElement:()=>new Element()};
 const window={location:{origin:'https://pilot.invalid',pathname:path},navigator:{clipboard:{writeText:async x=>copies.push(x)}},addEventListener:(k,f)=>{handlers[k]=f}};
 const fetcher=(u,opts)=>{const d=deferred();requests.push({url:new URL(u,window.location.origin).pathname,opts,d});return d.promise;}; // ignores abort intentionally: prove late results cannot render
 function reply(i,data,ok=true){requests[i].d.resolve({ok,json:async()=>data});}
 function bodyPending(i){const d=deferred();requests[i].d.resolve({ok:true,json:()=>d.promise});return d;}
 const ready=mountPilotUi({document,window,fetcher,AbortControllerCtor:AbortController});
 const text=()=>els.results.children.map(li=>li.children[0].textContent);
 const item=(id,body)=>({sourceRoomId:'r1',sourceMessageId:id,body,permalink:'/pilot/rooms/r1/messages/'+id});
 const list=(id,body)=>({items:[item(id,body)],next:null});
 async function auth(){reply(0,{ok:true});await ready;assert.equal(els.list.disabled,false);}
 return {els,handlers,requests,copies,reply,bodyPending,ready,text,item,list,auth};
}
const micro=()=>new Promise(r=>setImmediate(r));
await check('A response late after B rendered cannot overwrite',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick();x.els.q.value='B';const b=x.els.search.onsubmit({preventDefault(){}});
 assert.equal(x.requests[1].opts.signal.aborted,true);x.reply(2,x.list('b','B'));await b;x.reply(1,x.list('a','A'));await a;assert.deepEqual(x.text(),['B']);
});
await check('A JSON late after B rendered cannot overwrite',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick();const late=x.bodyPending(1);await micro();x.els.q.value='B';const b=x.els.search.onsubmit({preventDefault(){}});x.reply(2,x.list('b','B'));await b;late.resolve(x.list('a','A'));await a;assert.deepEqual(x.text(),['B']);
});
await check('old error after B does not clear newer DOM',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick();x.els.q.value='B';const b=x.els.search.onsubmit({preventDefault(){}});x.reply(2,x.list('b','B'));await b;x.requests[1].d.reject(Error('late'));await a;assert.deepEqual(x.text(),['B']);assert.equal(x.els.list.disabled,false);
});
await check('blank search invalidates previous result',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick();x.els.q.value=' ';await x.els.search.onsubmit({preventDefault(){}});assert.equal(x.requests[1].opts.signal.aborted,true);x.reply(1,x.list('a','A'));await a;assert.deepEqual(x.text(),[]);
});
for(const fail of ['none','csrf','post']){
 await check('logout clears and locks before any await, late response during '+fail,async()=>{
  const x=h();await x.auth();const first=x.els.list.onclick();x.reply(1,x.list('a','visible'));await first;
  const pending=x.els.list.onclick();const lo=x.els.logout.onclick();assert.deepEqual(x.text(),[]);assert.equal(x.els.list.disabled,true);assert.equal(x.requests[2].opts.signal.aborted,true);
  if(fail==='csrf'){x.reply(3,{},false);await lo;x.reply(2,x.list('z','stale'));await pending;}
  else{x.reply(3,{token:'synthetic'});await micro();assert.equal(x.requests[4].opts.method,'POST');if(fail==='post'){x.reply(4,{},false);await lo;x.reply(2,x.list('z','stale'));await pending;}else{x.reply(2,x.list('z','stale'));await pending;assert.deepEqual(x.text(),[]);x.reply(4,{ok:true});await lo;}}
  assert.deepEqual(x.text(),[]);assert.equal(x.els.list.disabled,true);
 });
}
await check('A JSON late after logout success remains hidden',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick(),late=x.bodyPending(1);await micro();const l=x.els.logout.onclick();x.reply(2,{token:'synthetic'});await micro();x.reply(3,{ok:true});await l;late.resolve(x.list('a','A'));await a;assert.deepEqual(x.text(),[]);
});
for(const permitted of [false,true]){
 await check('pagehide/bfcache pageshow '+(permitted?'status200':'status404')+' only status, no auto body',async()=>{
  const x=h();await x.auth();const first=x.els.list.onclick();x.reply(1,x.list('m','visible'));await first;
  const pending=x.els.list.onclick();x.handlers.pagehide({persisted:true});assert.deepEqual(x.text(),[]);assert.equal(x.els.list.disabled,true);
  const restored=x.handlers.pageshow({persisted:true});assert.equal(x.requests[3].url,'/auth/status');x.reply(3,{ok:true},permitted);await restored;
  x.reply(2,x.list('stale','stale'));await pending;assert.deepEqual(x.text(),[]);assert.equal(x.requests.length,4);assert.equal(x.els.list.disabled,!permitted);
  if(permitted){const explicit=x.els.list.onclick();x.reply(4,x.list('new','new'));await explicit;assert.deepEqual(x.text(),['new']);}
 });
}
await check('human detail shell status only then explicit fetch and AI link copy',async()=>{
 const x=h('/view/m1');await x.auth();assert.equal(x.requests.length,1);assert.equal(x.els.detail.hidden,false);
 const a=x.els.detail.onclick();assert.equal(x.requests[1].url,'/pilot/messages/m1');x.reply(1,x.item('m1','<script>text only</script>'));await a;
 const li=x.els.results.children[0];assert.equal(li.children[0].textContent,'<script>text only</script>');assert.equal(li.children[1].href,'/view/m1');await li.children[2].onclick();assert.deepEqual(x.copies,['https://pilot.invalid/pilot/rooms/r1/messages/m1']);
 x.handlers.pagehide({persisted:true});await li.children[2].onclick();assert.equal(x.copies.length,1);assert.deepEqual(x.text(),[]);
});
await check('pagination replaces old DOM and older page never reappears',async()=>{
 const x=h();await x.auth();const first=x.els.list.onclick();x.reply(1,{items:[x.item('m','first')],next:{afterSent:'123',afterId:'m'}});await first;const page=x.els.next.onclick();assert.deepEqual(x.text(),[]);
 x.els.q.value='new';const fresh=x.els.search.onsubmit({preventDefault(){}});x.reply(3,x.list('n','new'));await fresh;x.reply(2,x.list('old','old'));await page;assert.deepEqual(x.text(),['new']);
});
await check('static UI script has no configured source room and cannot preload any data',async()=>{
 const script=browserUiSource();assert.equal(script,browserUiSource('synthetic-source-room'));assert.doesNotMatch(script,/synthetic-source-room/);
 const x=h();assert.equal(x.requests.length,1);assert.equal(x.requests[0].url,'/auth/status');assert.equal(x.els.list.disabled,true);
 await x.els.list.onclick();assert.equal(x.requests.length,1);x.reply(0,{},false);await x.ready;assert.equal(x.els.list.disabled,true);assert.deepEqual(x.text(),[]);
});
await check('room-independent alias denial leaves no rendered body or source link',async()=>{
 const x=h();await x.auth();const a=x.els.list.onclick();assert.equal(x.requests[1].url,'/pilot/messages');
 x.reply(1,{error:'not_found'},false);await a;assert.deepEqual(x.text(),[]);assert.equal(x.els.list.disabled,true);assert.equal(x.copies.length,0);
});
for(const invalid of ['missing-room','unsafe-room','wrong-permalink','mixed-room']){
 await check('fail closed for '+invalid,async()=>{
  const x=h();await x.auth();const a=x.els.list.onclick();const row=x.item('m','never render');
  if(invalid==='missing-room')delete row.sourceRoomId;
  else if(invalid==='unsafe-room')row.sourceRoomId='r1/other';
  else if(invalid==='wrong-permalink')row.permalink='/pilot/rooms/r2/messages/m';
  const other={sourceRoomId:'r2',sourceMessageId:'n',body:'never render',permalink:'/pilot/rooms/r2/messages/n'};
  x.reply(1,{items:invalid==='mixed-room'?[row,other]:[row],next:null});await a;
  assert.deepEqual(x.text(),[]);assert.equal(x.els.list.disabled,true);assert.equal(x.copies.length,0);
 });
}
await check('human permalink login retains exact local target before and after unauthenticated status',async()=>{
 const x=h('/view/m1');const target='/auth/google/start?returnTo=%2Fview%2Fm1';
 assert.equal(x.els.login.href,target);assert.deepEqual(x.text(),[]);assert.equal(x.requests.length,1);
 x.reply(0,{},false);await x.ready;assert.equal(x.els.login.href,target);assert.equal(x.els.detail.disabled,true);assert.deepEqual(x.text(),[]);assert.equal(x.requests.length,1);
});
await check('human permalink reauth status stays body-free and preserves target while explicit detail works',async()=>{
 const x=h('/view/m1');await x.auth();assert.equal(x.els.login.href,'/auth/google/start?returnTo=%2Fview%2Fm1');
 x.handlers.pagehide({persisted:true});const restored=x.handlers.pageshow({persisted:true});x.reply(1,{ok:true});await restored;
 assert.equal(x.requests.length,2);assert.deepEqual(x.text(),[]);assert.equal(x.els.login.href,'/auth/google/start?returnTo=%2Fview%2Fm1');
 const click=x.els.detail.onclick();assert.equal(x.requests[2].url,'/pilot/messages/m1');x.reply(2,x.item('m1','safe'));await click;assert.deepEqual(x.text(),['safe']);
});
await check('root and invalid path never become a login continuation target',async()=>{
 for(const path of ['/','/view/m1/extra','/view/%2F%2Fevil.invalid','/pilot/messages/m1','/view/m1\n','/view/'+'a'.repeat(161)]){
  const x=h(path);assert.equal(x.els.login.href,'/auth/google/start');x.reply(0,{},false);await x.ready;assert.deepEqual(x.text(),[]);
 }
});
console.log(count+' UI async/DOM-double scenarios PASS');
