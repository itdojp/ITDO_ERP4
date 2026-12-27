import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import {readFileSync} from 'node:fs';
export const readSQL=readFileSync(new URL('./pilot-read.sql',import.meta.url),'utf8');
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
function sessionHash(cookie,name){
  const parts=String(cookie??'').split(';').map(s=>s.trim());
  const found=parts.filter(s=>s.startsWith(name+'='));
  if(found.length!==1) return null;
  const token=found[0].slice(name.length+1);
  return /^[A-Za-z0-9_-]{32,512}$/.test(token)?digest(token):null;
}
function parseTarget(raw, sourceRoomId){
  if(!raw?.startsWith('/')||raw.startsWith('//')||raw.includes('#')) return null;
  let u;try{u=new URL(raw,'http://local.invalid');}catch{return null;}
  const prefix='/pilot/rooms/'+sourceRoomId;
  let kind,value='';
  if(u.pathname===prefix+'/messages') kind='list';
  else if(u.pathname===prefix+'/search'){kind='search';value=u.searchParams.get('q')??'';if(!value.trim()||value.length>200||value.includes('\0'))return null;}
  else if(u.pathname.startsWith(prefix+'/messages/')){kind='detail';value=u.pathname.slice((prefix+'/messages/').length);if(!id(value))return null;}
  else return null;
  const allowed=kind==='detail'?[]:kind==='search'?['q','afterSent','afterId','limit']:['afterSent','afterId','limit'];
  if([...u.searchParams.keys()].some(k=>!allowed.includes(k)||u.searchParams.getAll(k).length!==1))return null;
  const afterSent=u.searchParams.get('afterSent'),afterId=u.searchParams.get('afterId');
  if((afterSent===null)!==(afterId===null)||afterSent!==null&&(!/^\d{1,10}$/.test(afterSent)||Number(afterSent)>4102444800||!id(afterId)))return null;
  const rawLimit=u.searchParams.get('limit')??'50';
  if(!/^\d{1,2}$/.test(rawLimit)||Number(rawLimit)<1||Number(rawLimit)>50)return null;
  return {kind,value,afterSent,afterId,limit:kind==='detail'?1:Number(rawLimit)};
}
// Factory only. The caller must provide the isolated DB query implementation;
// no broad ERP server registration; no raw SQL, account override, agent or posting route.
export function createPilotReadServer({query,sourceRoomId,cookieName='erp4_session'}){
  if(!id(sourceRoomId)||typeof query!=='function'||!id(cookieName))throw Error('INVALID_PILOT_CONFIG');
  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options','nosniff');
    const send=(code,payload)=>{res.statusCode=code;res.end(JSON.stringify(payload));};
    if(req.method!=='GET')return send(404,{error:'not_found'});
    const route=parseTarget(req.url,sourceRoomId);
    if(!route)return send(404,{error:'not_found'});
    const hash=sessionHash(req.headers.cookie,cookieName);
    if(!hash)return send(404,{error:'not_found'});
    try{
      const result=await query(readSQL,[sourceRoomId,hash,route.kind,route.value,route.afterSent,route.afterId,route.limit]);
      if(!Array.isArray(result.rows)||!result.rows.length)return send(404,{error:'not_found'});
      // Gate returns one NULL row for an authorized but empty list/search.
      if(result.rows.some(r=>r.sourceRoomId!==sourceRoomId))return send(503,{error:'unavailable'});
      const items=result.rows.filter(r=>r.sourceMessageId!==null).map(r=>{
        if(!id(r.sourceMessageId)||!id(r.sourceAuthorId)||typeof r.body!=='string'||!/^\d{1,10}$/.test(r.sentSeconds))throw Error('INVALID_ROW');
        return {sourceRoomId,sourceMessageId:r.sourceMessageId,sourceAuthorId:r.sourceAuthorId,sentSeconds:r.sentSeconds,
          parentSourceMessageId:r.parentSourceMessageId,body:r.body,
          permalink:'/pilot/rooms/'+sourceRoomId+'/messages/'+r.sourceMessageId};
      });
      if(route.kind==='detail')return items.length===1?send(200,items[0]):send(404,{error:'not_found'});
      const last=items.at(-1);
      return send(200,{items,next:items.length===route.limit?{afterSent:last.sentSeconds,afterId:last.sourceMessageId}:null});
    }catch{return send(503,{error:'unavailable'});}
  });
}
