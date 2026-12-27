// One-origin company-owner pilot probe classifier. Separate from existing check-pilot-https.cjs.
// Inputs are synthetic observed metadata/body, never production secrets. No network or logging.
import {createHash} from 'node:crypto';
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(x);
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const sha=x=>createHash('sha256').update(x).digest('hex');
const fail=reason=>({ok:false,reason}),pass=reason=>({ok:true,reason});
function origin(x){const u=new URL(x);if(u.protocol!=='https:'||u.username||u.password||u.port||u.pathname!=='/'||u.search||u.hash||u.origin!==x)throw Error('origin');return u.origin;}
function one(h,k){const xs=h.filter(x=>Array.isArray(x)&&x.length===2&&String(x[0]).toLowerCase()===k);return xs.length===1?String(xs[0][1]):null;}
function hasDuplicate(h,k){return h.filter(x=>Array.isArray(x)&&x.length===2&&String(x[0]).toLowerCase()===k).length>1;}
export function evaluate(cfg,caseName,ob){
 let base,team;try{base=origin(cfg.origin);team=origin(cfg.accessIssuer);}catch{return fail('origin');}
 if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)||!validId(cfg.room)||!validId(cfg.message)||!validId(cfg.author)||!validId(cfg.outsideRoom)||cfg.outsideRoom===cfg.room||!digest(cfg.appSha)||!digest(cfg.uiSha)||typeof cfg.syntheticText!=='string'||!cfg.syntheticText.startsWith('SYNTHETIC-')||cfg.syntheticText.length>256)return fail('fixture');
 const prefix='/pilot/rooms/'+cfg.room, detailPath=prefix+'/messages/'+cfg.message;
 const specs={
  'anonymous-root':['/','edge'],'anonymous-list':[prefix+'/messages','edge'],'anonymous-ui-list':['/pilot/messages','edge'],
  'access-health':['/healthz','health'],'access-app':['/','app'],'access-script':['/pilot-ui.js','ui'],
  'access-only-list':[prefix+'/messages','deny'],'access-only-search':[prefix+'/search?q=SYNTHETIC','deny'],
  'access-only-detail':[detailPath,'deny'],'revoked-session':[detailPath,'deny'],'expired-acl':[detailPath,'deny'],
  'outside-room':['/pilot/rooms/'+cfg.outsideRoom+'/messages','deny'],'missing-message':[prefix+'/messages/missing','deny'],
  'generic-route':['/auth/sessions','deny'],'owner-list':[prefix+'/messages','list'],
  'owner-search':[prefix+'/search?q=SYNTHETIC','list'],'owner-detail':[detailPath,'detail'],
  'access-only-ui-list':['/pilot/messages','deny'],'access-only-ui-search':['/pilot/search?q=SYNTHETIC','deny'],
  'access-only-ui-detail':['/pilot/messages/'+cfg.message,'deny'],
  'owner-ui-list':['/pilot/messages','list'],'owner-ui-search':['/pilot/search?q=SYNTHETIC','list'],
  'owner-ui-detail':['/pilot/messages/'+cfg.message,'detail'],
  'revoked-ui-detail':['/pilot/messages/'+cfg.message,'deny'],'expired-ui-detail':['/pilot/messages/'+cfg.message,'deny']
 };
 const spec=specs[caseName];if(!spec)return fail('case');
 const [path,kind]=spec;
 if(ob?.transportOk!==true||ob.method!=='GET'||ob.redirectCount!==0||ob.effectiveUrl!==base+path||!Array.isArray(ob.headers)||typeof ob.body!=='string'||Buffer.byteLength(ob.body)>65536||!Number.isInteger(ob.status))return fail('transport');
 if(!ob.headers.every(x=>Array.isArray(x)&&x.length===2&&typeof x[0]==='string'&&/^[A-Za-z0-9-]+$/.test(x[0])&&typeof x[1]==='string'&&!/[\r\n\0]/.test(x[1])))return fail('malformed_header');
 if(['location','content-type','cache-control','referrer-policy','x-content-type-options'].some(k=>hasDuplicate(ob.headers,k)))return fail('duplicate_header');
 const type=(one(ob.headers,'content-type')||'').split(';')[0].trim().toLowerCase(),loc=one(ob.headers,'location');
 if(kind==='edge'){
  const denial=ob.body===''||(type==='text/plain'&&['Forbidden','Unauthorized','Access denied','Access login required'].includes(ob.body.trim()));
  if(!denial)return fail('unknown_anonymous_body');
  if([401,403].includes(ob.status)&&!loc)return pass('edge_denied');
  if(![302,303,307,308].includes(ob.status)||!loc)return fail('edge_status');
  let u;try{u=new URL(loc);}catch{return fail('edge_location');}
  if(u.origin!==team||u.username||u.password||u.hash||!u.pathname.startsWith('/cdn-cgi/access/login/'))return fail('edge_location');
  return pass('edge_login_required');
 }
 if(loc||one(ob.headers,'cache-control')!=='no-store'||one(ob.headers,'x-content-type-options')?.toLowerCase()!=='nosniff'||one(ob.headers,'referrer-policy')!=='no-referrer')return fail('origin_headers');
 if(kind==='deny')return ob.status===404&&type==='application/json'&&ob.body==='{"error":"not_found"}'?pass('origin_denied'):fail('denial_shape');
 if(ob.status!==200)return fail('owner_status');
 if(kind==='health')return type==='application/json'&&ob.body==='{"ok":true}'?pass('health'):fail('health_shape');
 if(kind==='app'||kind==='ui'){const want=kind==='app'?cfg.appSha:cfg.uiSha;if(sha(ob.body)!==want||type!==(kind==='app'?'text/html':'text/javascript'))return fail('asset_bytes');return pass('asset_bytes');}
 // Exact synthetic data fixture in service JSON property order (reject duplicate keys, extra body, wrong link).
 const item={sourceRoomId:cfg.room,sourceMessageId:cfg.message,sourceAuthorId:cfg.author,sentSeconds:'1735689600',parentSourceMessageId:null,body:cfg.syntheticText,permalink:detailPath};
 const expected=kind==='detail'?item:{items:[item],next:null};
 if(type!=='application/json'||ob.body!==JSON.stringify(expected))return fail('fixture_or_permalink');
 return pass(kind==='detail'?'expected_detail':'expected_list');
}
export function conclude(cfg,observations){
 const required=['anonymous-root','anonymous-list','anonymous-ui-list','access-health','access-app','access-script','access-only-list','access-only-search','access-only-detail','owner-list','owner-search','owner-detail','revoked-session','expired-acl','outside-room','missing-message','generic-route','access-only-ui-list','access-only-ui-search','access-only-ui-detail','owner-ui-list','owner-ui-search','owner-ui-detail','revoked-ui-detail','expired-ui-detail'];
 if(!Array.isArray(observations)||observations.length!==required.length)return fail('incomplete');
 const results=Object.create(null);for(const row of observations){if(!required.includes(row?.caseName)||row.caseName in results)return fail('duplicate_or_unknown_case');results[row.caseName]=evaluate(cfg,row.caseName,row.observation);}
 const missing=required.filter(k=>!results[k]?.ok);return missing.length?{ok:false,reason:'case_hold',missing}:{ok:true,reason:'synthetic_probe_matrix_pass'};
}

