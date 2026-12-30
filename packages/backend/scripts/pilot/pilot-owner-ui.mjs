// Owner UI lifecycle. The function is serialized as a static same-origin script, no inline data.
export function mountPilotUi({document,window,fetcher,AbortControllerCtor}){
 const base='/pilot',$=id=>document.getElementById(id),origin=window.location.origin;
 const detailId=window.location.pathname.startsWith('/view/')?window.location.pathname.slice(6):null;
 const idOk=x=>typeof x==='string'&&/^[-A-Za-z0-9_]{1,160}$/.test(x)&&!(/[^A-Za-z0-9_-]/.test(x));
 // The server shell also supplies this local link, including before script mount.
 // Never place a JSON/API path, room identifier or arbitrary URL in the auth target.
 $('login').href='/auth/google/start'+(idOk(detailId)?'?returnTo='+encodeURIComponent('/view/'+detailId):'');
 let gen=0,ctl=null,state='locked',next=null,kind='messages',query='';
 function clear(){ $('results').replaceChildren();$('next').hidden=true;next=null; }
 function controls(){const enabled=state==='active';$('list').disabled=!enabled;$('q').disabled=!enabled;$('searchButton').disabled=!enabled;$('detail').hidden=!idOk(detailId);$('detail').disabled=!enabled;$('next').disabled=!enabled;$('logout').disabled=state==='logout';}
 function begin(s,clearNow=true){gen++;if(ctl)ctl.abort();ctl=new AbortControllerCtor();state=s;if(clearNow)clear();if(s!=='active'){$('q').value='';kind='messages';query='';}controls();return {g:gen,signal:ctl.signal};}
 function current(g,s){return g===gen&&state===s;}
 function opts(signal,extra={}){return {credentials:'same-origin',cache:'no-store',signal,...extra};}
 function label(t){$('status').textContent=t;}
 function lock(msg){begin('locked');label(msg);}
 async function reauth(){const {g,signal}=begin('checking');label('認証状態を確認中');try{
  const r=await fetcher('/auth/status',opts(signal));if(!current(g,'checking'))return;
  if(!r.ok)throw Error('denied');
  const d=await r.json();if(!current(g,'checking'))return;
  if(d?.ok!==true)throw Error('denied');
  if(!current(g,'checking'))return;state='active';controls();label('認証済み。表示する操作を選んでください。');
 }catch{if(current(g,'checking'))lock('再認証してください。');}}
 function item(m,g){
  if(!idOk(m?.sourceRoomId)||!idOk(m.sourceMessageId)||typeof m.body!=='string')throw Error('invalid');
  const stable='/pilot/rooms/'+m.sourceRoomId+'/messages/'+m.sourceMessageId;if(m.permalink!==stable)throw Error('invalid');
  const li=document.createElement('li'),a=document.createElement('a'),p=document.createElement('p'),copy=document.createElement('button');
  p.textContent=m.body;a.href='/view/'+m.sourceMessageId;a.textContent='原文表示';
  copy.type='button';copy.textContent='AI参照URLをコピー';
  copy.onclick=async()=>{if(!current(g,'active'))return;try{await window.navigator.clipboard.writeText(new URL(stable,origin).href);if(current(g,'active'))label('AI参照URLをコピーしました。');}catch{if(current(g,'active'))label('コピーできません。');}};
  li.append(p,a,copy);return li;
 }
 async function read(mode,q='',page=false){
  if(state!=='active')return;
  if(mode==='search'&&!q){begin('active');label('検索語を入力してください。');return;}
  const previous=page?next:null;if(page&&!previous){begin('active');label('次のページはありません。');return;}
  const {g,signal}=begin('active');kind=mode;query=q;
  // Each page replaces the old DOM, so no retained row callbacks or stale body.
  try{
   const u=new URL(base+(mode==='detail'?'/messages/'+detailId: '/'+mode),origin);
   if(mode==='search')u.searchParams.set('q',q);
   if(previous){u.searchParams.set('afterSent',previous.afterSent);u.searchParams.set('afterId',previous.afterId);}
   const r=await fetcher(u,opts(signal));if(!current(g,'active'))return;
   if(!r.ok)throw Error('denied');
   const d=await r.json();if(!current(g,'active'))return;
   const items=mode==='detail'?[d]:d?.items;if(!Array.isArray(items)||items.length>50||items.some(m=>m?.sourceRoomId!==items[0]?.sourceRoomId))throw Error('invalid');
   const cursor=mode==='detail'?null:d.next;
   if(cursor!==null&&(!cursor||!/^\d{1,10}$/.test(cursor.afterSent)||!idOk(cursor.afterId)))throw Error('invalid');
   const nodes=items.map(m=>item(m,g));if(!current(g,'active'))return;
   $('results').append(...nodes);next=cursor;$('next').hidden=!next;label('表示しました。');
  }catch{if(current(g,'active'))lock('表示できません。再認証または閲覧権限を確認してください。');}
 }
 async function logout(){
  // Clear before any await, including a failed CSRF request or POST.
  const {g,signal}=begin('logout');label('ログアウト中');
  try{const a=await fetcher('/auth/csrf',opts(signal));if(!current(g,'logout'))return;if(!a.ok)throw Error('csrf');
   const d=await a.json();if(!current(g,'logout'))return;if(typeof d?.token!=='string')throw Error('csrf');
   const r=await fetcher('/auth/logout',opts(signal,{method:'POST',headers:{'X-Pilot-Csrf':d.token}}));if(!current(g,'logout'))return;if(!r.ok)throw Error('logout');
   lock('ERP4 ログアウト済み。');
  }catch{if(current(g,'logout'))lock('ログアウト状態を確認できません。本文は非表示です。');}
 }
 $('search').onsubmit=e=>{e.preventDefault();return read('search',$('q').value.trim());};
 $('list').onclick=()=>read('messages');$('detail').onclick=()=>idOk(detailId)?read('detail'):undefined;
 $('next').onclick=()=>read(kind,query,true);$('logout').onclick=logout;
 // bfcache can retain the DOM; clear on both lifecycle edges, never preload a message.
 window.addEventListener('pagehide',()=>{begin('locked');label('再認証が必要です。');});
 window.addEventListener('pageshow',()=>reauth());
 controls();return reauth();
}
export function browserUiSource(){
 return '('+mountPilotUi.toString()+')({document,window,fetcher:window.fetch.bind(window),AbortControllerCtor:AbortController});';
}
