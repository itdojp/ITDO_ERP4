// Production and synthetic integration share this HTTP router, never an alternate listener in the executable.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {jwtVerify} from 'jose';
import {browserUiSource} from './pilot-owner-ui.mjs';
import {accessOwner,googleOwner,sessionOwner,exactHeader,route,safeCookieHeader,validPilotReturnTo} from './pilot-http-policy.mjs';
export function makeAccessVerifier(c,key){return async token=>(await jwtVerify(token,key,{issuer:c.issuer,audience:c.accessAud,algorithms:['RS256'],requiredClaims:['exp','iat','nbf','sub','email','type'],maxTokenAge:'15 minutes',clockTolerance:0})).payload;}
const html='<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ERP4 1室 Pilot</title></head><body><h1>ERP4 1室 Pilot</h1><p id="status"></p><a id="login" href="/auth/google/start">ERP4 ログイン</a><button id="logout" type="button">ログアウト</button><form id="search"><label>検索 <input id="q" maxlength="200" disabled></label><button id="searchButton" disabled>検索</button></form><button id="list" disabled>一覧</button><button id="detail" hidden disabled>詳細を表示</button><button id="next" hidden disabled>次へ</button><ol id="results"></ol><script src="/pilot-ui.js" defer></script></body></html>';

export function createOwnerPilotHttp({c,issuer,bff,auth,verifyAccess}){
function send(res,code,body,type='application/json; charset=utf-8'){res.statusCode=code;res.setHeader('Content-Type',type);res.end(typeof body==='string'?body:JSON.stringify(body));}
function deny(res){send(res,404,{error:'not_found'})}
function redirect(res,target,setCookies=[]){if(setCookies.length)res.setHeader('Set-Cookie',setCookies);res.statusCode=303;res.setHeader('Location',target);res.end();}
async function current(cookie){
 const s=await auth.resolveAuthSession(issuer,cookie??undefined);
 if(!sessionOwner(c,s)) return null;
 const identity=await auth.resolveGoogleUserIdentity(issuer,{issuer:s.issuer,providerSubject:s.providerSubject});
 return identity?.id===s.userIdentityId&&identity.userAccountId===c.account&&auth.isIdentityUsable(identity)?s:null;
}
function equals(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length>512||b.length>512)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
const server=createServer({maxHeaderSize:16384},async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 try{
  if(exactHeader(req,'host')!==new URL(c.origin).host)return deny(res);
  const token=exactHeader(req,'cf-access-jwt-assertion');if(!token||token.length>12288)return deny(res);
  const payload=await verifyAccess(token);
  if(!accessOwner(c,payload))return deny(res);
  const r=route(c,req);if(!r)return deny(res);
  const cookie=safeCookieHeader(req);
  if(r.kind==='login'){const flow=await auth.createGoogleAuthFlow(issuer,{returnTo:r.returnTo});const u=new URL(flow.redirectUrl);if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth')return deny(res);return redirect(res,flow.redirectUrl,[flow.setCookie]);}
  if(r.kind==='callback'){
   if(!cookie)return deny(res);
   const flow=await auth.consumeGoogleAuthFlow(issuer,{cookieHeader:cookie,state:r.state});if(!flow||!validPilotReturnTo(flow.returnTo))return deny(res);
   const tokens=await auth.exchangeGoogleAuthorizationCode(r.code,flow.codeVerifier);if(!tokens.id_token)return deny(res);
   const verified=await auth.verifyGoogleIdToken(tokens.id_token,flow.nonce);if(!googleOwner(c,verified))return deny(res);
   const ident=await auth.resolveGoogleUserIdentity(issuer,{issuer:verified.issuer,providerSubject:verified.providerSubject});
   if(ident?.userAccountId!==c.account||!auth.isIdentityUsable(ident))return deny(res);
   const created=await auth.createAuthSession(issuer,{userAccountId:ident.userAccountId,userIdentityId:ident.id,providerType:ident.providerType,issuer:ident.issuer,providerSubject:ident.providerSubject});
   console.info('PILOT_AUTH_LOGIN_OK');return redirect(res,flow.returnTo,[created.setCookie,auth.buildAuthFlowClearCookie()]);
  }
  if(r.kind==='/healthz')return send(res,200,{ok:true});
  if(r.kind==='/')return send(res,200,html,'text/html; charset=utf-8');
  if(r.kind==='view'){
   // route has already whitelisted the exact relative /view/:message target.
   const viewHtml=html.replace('href="/auth/google/start"','href="/auth/google/start?returnTo='+encodeURIComponent(r.returnTo)+'"');
   return send(res,200,viewHtml,'text/html; charset=utf-8');
  }
  if(r.kind==='/pilot-ui.js')return send(res,200,browserUiSource(),'text/javascript; charset=utf-8');
  if(!cookie||!await current(cookie))return deny(res);
  if(r.kind==='read'){if(r.target)req.url=r.target;return bff.emit('request',req,res);}
  if(r.kind==='/auth/status')return send(res,200,{ok:true});
  if(r.kind==='/auth/csrf'){const x=auth.ensureAuthCsrfToken(cookie);if(x.setCookie)res.setHeader('Set-Cookie',x.setCookie);return send(res,200,{token:x.csrfToken});}
  if(r.kind==='logout'){if(!equals(exactHeader(req,'x-pilot-csrf'),auth.readAuthCsrfToken(cookie)))return deny(res);await auth.revokeAuthSession(issuer,cookie);console.info('PILOT_AUTH_LOGOUT_OK');res.setHeader('Set-Cookie',[auth.buildAuthSessionClearCookie(),auth.buildAuthCsrfClearCookie()]);return send(res,200,{ok:true});}
  return deny(res);
 }catch{if(!res.headersSent)deny(res);else res.destroy();}
});

server.requestTimeout=10000;server.headersTimeout=5000;return server;
}
