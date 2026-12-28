// Candidate: pure route and identity policy for one-room pilot; no filesystem/network in this module.
const token=/^[A-Za-z0-9_-]{1,160}$/;
const canonicalOrigin=s=>{let u;try{u=new URL(s)}catch{throw Error('INVALID_ORIGIN')};if(u.protocol!=='https:'||u.username||u.password||u.port||u.pathname!=='/'||u.search||u.hash||u.origin!==s)throw Error('INVALID_ORIGIN');return u.origin};
export function config(env){
 if(env.NODE_ENV!=='production'||env.ERP4_PILOT_MODE!=='isolated-company-owner-only'||env.AUTH_MODE!=='jwt_bff'||env.AUTH_ALLOW_HEADER_FALLBACK_IN_PROD!=='false'||env.AUTH_SESSION_COOKIE_SECURE!=='true')throw Error('PRODUCTION_GATE');
 if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||env.JWT_PUBLIC_KEY||env.AUTH_SESSION_COOKIE_NAME!=='erp4_pilot_session'||env.AUTH_SESSION_FLOW_COOKIE_NAME!=='erp4_pilot_flow'||env.AUTH_CSRF_COOKIE_NAME!=='erp4_pilot_csrf'||env.AUTH_SESSION_ABSOLUTE_TTL_HOURS!=='1'||env.AUTH_SESSION_IDLE_TTL_MINUTES!=='15'||env.AUTH_SESSION_FLOW_TTL_MINUTES!=='5')throw Error('COOKIE_CONFIG');
 const origin=canonicalOrigin(env.ERP4_PILOT_PUBLIC_ORIGIN),issuer=canonicalOrigin(env.ERP4_PILOT_ACCESS_ISSUER);
 if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||env.AUTH_FRONTEND_ORIGIN!==origin||env.GOOGLE_OIDC_REDIRECT_URI!==origin+'/auth/google/callback'||env.JWT_ISSUER!=='https://accounts.google.com'||env.JWT_JWKS_URL!=='https://www.googleapis.com/oauth2/v3/certs'||!env.GOOGLE_OIDC_CLIENT_ID||env.JWT_AUDIENCE!==env.GOOGLE_OIDC_CLIENT_ID||!env.GOOGLE_OIDC_CLIENT_SECRET)throw Error('AUTH_CONFIG');
 for(const k of ['ERP4_PILOT_SOURCE_ROOM','ERP4_PILOT_OWNER_ACCESS_SUB','ERP4_PILOT_OWNER_GOOGLE_SUB','ERP4_PILOT_OWNER_ACCOUNT'])if(!token.test(env[k]||''))throw Error('OWNER_CONFIG');
 const accessAud=env.ERP4_PILOT_ACCESS_AUD;if(!/^[a-f0-9]{64}$/.test(accessAud||''))throw Error('AUD_CONFIG');
 const email=env.ERP4_PILOT_OWNER_EMAIL;if(!/^[^\s@]+@[^\s@]+$/.test(email||'')||email!==email.toLowerCase())throw Error('EMAIL_CONFIG');
 if(env.ERP4_PILOT_DB!=='erp4_pilot_acl')throw Error('DB_CONFIG');
 const names=['ERP4_PILOT_READ_URL','ERP4_PILOT_AUTH_URL'];const roles=['read','auth'];
 const db=names.map((k,i)=>{let u;try{u=new URL(env[k])}catch{throw Error('DB_CONFIG')};if(u.protocol!=='postgresql:'||u.pathname!=='/'+env.ERP4_PILOT_DB||u.username!==env.ERP4_PILOT_DB+'_'+roles[i]||!u.password||u.hash||u.search!=='?schema=public'||u.hostname!=='127.0.0.1')throw Error('DB_CONFIG');return u});
 if(db[0].hostname!==db[1].hostname||db[0].port!==db[1].port||db[0].password===db[1].password)throw Error('DB_BOUNDARY');
 if(env.DATABASE_URL||env.SHADOW_DATABASE_URL)throw Error('AMBIENT_DB_FORBIDDEN');
 const port=Number(env.ERP4_PILOT_PORT||'3301');if(!Number.isInteger(port)||port<1024||port>65535)throw Error('PORT');
 return Object.freeze({origin,issuer,accessAud,email,room:env.ERP4_PILOT_SOURCE_ROOM,accessSub:env.ERP4_PILOT_OWNER_ACCESS_SUB,googleSub:env.ERP4_PILOT_OWNER_GOOGLE_SUB,account:env.ERP4_PILOT_OWNER_ACCOUNT,dbName:env.ERP4_PILOT_DB,readUrl:db[0].href,authUrl:db[1].href,port});
}
export function accessOwner(c,p){return p?.sub===c.accessSub&&p.email===c.email&&p.type==='app'}
export function googleOwner(c,v){return v?.providerType==='google_oidc'&&v.issuer==='https://accounts.google.com'&&v.providerSubject===c.googleSub&&v.payload?.email===c.email&&v.payload?.email_verified===true&&Number.isSafeInteger(v.payload?.exp)&&v.payload.exp>Math.floor(Date.now()/1000)}
export function sessionOwner(c,s){return s?.providerType==='google_oidc'&&s.issuer==='https://accounts.google.com'&&s.providerSubject===c.googleSub&&s.userAccountId===c.account}
export function exactHeader(req,name){const xs=[];for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()===name)xs.push(req.rawHeaders[i+1]);return xs.length===1?xs[0]:null}
// Owner UI destinations only. Never accept a JSON/API target or an absolute URL.
export function validPilotReturnTo(value){
 if(value==='/')return true;
 if(typeof value!=='string'||!value.startsWith('/view/'))return false;
 const id=value.slice(6);
 return token.test(id)&&!(/[^A-Za-z0-9_-]/.test(id));
}
export function route(c,req){
 const raw=req.url;if(typeof raw!=='string'||raw.length>4096||!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\')||raw.includes('#')||/[\x00-\x20]/.test(raw))return null;
 let u;try{u=new URL(raw,c.origin)}catch{return null}
 if(u.origin!==c.origin||u.pathname!==raw.split('?')[0])return null;
 const unique=[...u.searchParams.keys()].every(k=>u.searchParams.getAll(k).length===1);
 if(!unique)return null;
 const exact=(p,method='GET')=>u.pathname===p&&req.method===method;
 if(exact('/auth/google/start')){
  if(u.search==='')return {kind:'login',returnTo:'/'};
  const returnTo=u.searchParams.get('returnTo');
  return [...u.searchParams.keys()].length===1&&validPilotReturnTo(returnTo)?{kind:'login',returnTo}:null;
 }
 if(exact('/auth/google/callback')&&[...u.searchParams.keys()].every(k=>['code','state','scope','authuser','prompt','hd'].includes(k))&&u.searchParams.get('code')&&u.searchParams.get('state'))return {kind:'callback',code:u.searchParams.get('code'),state:u.searchParams.get('state')};
 if(exact('/auth/logout','POST')&&u.search===''&&exactHeader(req,'origin')===c.origin&&!exactHeader(req,'transfer-encoding')&&[null,'0'].includes(exactHeader(req,'content-length')))return {kind:'logout'};
 if(req.method!=='GET')return null;
 if(['/','/pilot-ui.js','/healthz','/auth/status','/auth/csrf'].includes(u.pathname)&&u.search==='')return {kind:u.pathname};
 if(u.pathname.startsWith('/view/')&&u.search===''&&validPilotReturnTo(u.pathname))return {kind:'view',returnTo:u.pathname};
 const prefix='/pilot/rooms/'+c.room;
 // UI aliases reveal no configured source room. Only the authenticated router
 // dispatches this fixed target to the existing one-room ACL read server.
 if(u.pathname==='/pilot/messages'||u.pathname==='/pilot/search'||(u.pathname.startsWith('/pilot/messages/')&&token.test(u.pathname.slice('/pilot/messages/'.length))))
  return {kind:'read',target:prefix+u.pathname.slice('/pilot'.length)+u.search};
 if(u.pathname===prefix+'/messages'||u.pathname===prefix+'/search'||(u.pathname.startsWith(prefix+'/messages/')&&token.test(u.pathname.slice((prefix+'/messages/').length))))return {kind:'read'};
 return null;
}
export function safeCookieHeader(req){const h=exactHeader(req,'cookie');if(!h||h.length>8192)return null;const names=h.split(';').map(s=>s.trim().split('=')[0]);return new Set(names).size===names.length?h:null}

