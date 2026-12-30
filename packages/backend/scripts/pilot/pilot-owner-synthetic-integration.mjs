// Future exact-scope GitHub-hosted synthetic CI only. No external OAuth/Access request.
// Real JOSE signatures, existing Google ID verifier/PKCE-flow session functions, Prisma roles, HTTP loopback and existing ACL gate.
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync,sign} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import path from 'node:path';
import {generateKeyPair,exportJWK,exportSPKI,createLocalJWKSet,SignJWT} from 'jose';
import {PrismaClient} from '@prisma/client';
import {PrismaPg} from '@prisma/adapter-pg';
import * as gateway from '../../dist/services/authGateway.js';
import {createPrismaImportDatabase} from '../../dist/adapters/chat/prismaImportTransaction.js';
import {buildReadOnlyPilot,buildRefreshPilot} from './pilot-prisma-bind.mjs';
import {makeAccessVerifier,createOwnerPilotHttp} from './pilot-owner-http.mjs';
import {config} from './pilot-http-policy.mjs';
assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_REF,'refs/heads/dot/pilot-owner-integration-20261228');assert.equal(process.env.ERP4_OWNER_SYNTHETIC_CONFIRM,'1');assert.ok(!process.env.DATABASE_URL&&!process.env.SHADOW_DATABASE_URL);
const root=await realpath(process.env.ERP4_OWNER_SYNTHETIC_ROOT);assert.equal(path.dirname(root),await realpath(process.env.RUNNER_TEMP));
const db='erp4_pilot_acl',roles=['admin','read','refresh','import','auth'],urls={};
for(const role of roles){const u=new URL(process.env['ERP4_OWNER_'+role.toUpperCase()+'_URL']);assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'127.0.0.1');assert.equal(u.pathname,'/'+db);assert.equal(u.username,db+'_'+role);assert.match(u.password,/^[a-f0-9]{64}$/);assert.equal(u.search,'?schema=public');urls[role]=u.href;}
assert.equal(new Set(roles.map(r=>new URL(urls[r]).port)).size,1);assert.equal(new Set(roles.map(r=>new URL(urls[r]).password)).size,roles.length);
const clients=Object.fromEntries(roles.map(r=>[r,new PrismaClient({adapter:new PrismaPg({connectionString:urls[r]})})]));
const {admin,read,refresh,import:imp,auth:issuer}=clients;
async function ident(client,r){const a=await client.$queryRawUnsafe('SELECT current_database() AS db,current_user AS role');assert.deepEqual(a,[{db,role:db+'_'+r}]);}
const act=async(label,fn)=>{await fn();console.log(label+': PASS');};
function sqlState(err,want){const obj=err?.meta?.driverAdapterError?.cause;return [err?.code,err?.meta?.code,err?.cause?.code,obj?.originalCode,obj?.code,err?.cause?.originalCode].includes(want)||new RegExp('(?:^|\\W)'+want+'(?:\\W|$)').test(String(err?.message??''))}
const rejected=op=>assert.rejects(op,e=>sqlState(e,'42501'));
const owner='synthetic-owner',subject='synthetic-google-owner',mail='synthetic-owner@example.invalid',accessSub='synthetic-access-owner',room='synthetic-source',native='synthetic-room',outside='synthetic-other-room',author='synthetic-author',nowSec=()=>Math.floor(Date.now()/1000);
const accessKeys=await generateKeyPair('RS256'),wrongKeys=await generateKeyPair('RS256'),googleKeys=await generateKeyPair('RS256',{extractable:true});
const jwk=await exportJWK(accessKeys.publicKey);jwk.kid='fixture';jwk.alg='RS256';jwk.use='sig';
const local=createLocalJWKSet({keys:[jwk]});
const c={origin:'https://pilot.invalid',issuer:'https://fixture.cloudflareaccess.com',accessAud:'a'.repeat(64),email:mail,room,accessSub,googleSub:subject,account:owner};
Object.assign(process.env,{NODE_ENV:'test',JWT_ISSUER:'https://accounts.google.com',JWT_AUDIENCE:'synthetic-client',GOOGLE_OIDC_CLIENT_ID:'synthetic-client',GOOGLE_OIDC_CLIENT_SECRET:'synthetic-secret',GOOGLE_OIDC_REDIRECT_URI:c.origin+'/auth/google/callback',AUTH_FRONTEND_ORIGIN:c.origin,AUTH_SESSION_COOKIE_SECURE:'true',AUTH_SESSION_COOKIE_NAME:'erp4_pilot_session',AUTH_SESSION_FLOW_COOKIE_NAME:'erp4_pilot_flow',AUTH_CSRF_COOKIE_NAME:'erp4_pilot_csrf',AUTH_SESSION_ABSOLUTE_TTL_HOURS:'1',AUTH_SESSION_IDLE_TTL_MINUTES:'15',AUTH_SESSION_FLOW_TTL_MINUTES:'5',JWT_JWKS_URL:'',JWT_PUBLIC_KEY:await exportSPKI(googleKeys.publicKey)});
assert.throws(()=>config(process.env),/PRODUCTION_GATE/); // test harness never calls production executable
const oidcKey=generateKeyPairSync('ed25519');
async function token(extra={},key=accessKeys.privateKey){const t=nowSec();return new SignJWT({email:mail,type:'app',...extra}).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuer(extra.iss??c.issuer).setAudience(extra.aud??c.accessAud).setSubject(extra.sub??accessSub).setIssuedAt(extra.iat??t).setNotBefore(extra.nbf??t-1).setExpirationTime(extra.exp??t+300).sign(key);}
async function google(nonce,{wrong=false}={}){const t=nowSec();return new SignJWT({email:mail,email_verified:true,nonce:wrong?'wrong':nonce}).setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com').setAudience('synthetic-client').setSubject(subject).setIssuedAt(t).setExpirationTime(t+300).sign(googleKeys.privateKey);}
const codes=new Map();let codeSerial=0;const localAuth={...gateway,exchangeGoogleAuthorizationCode:async(code)=>{const id_token=codes.get(code);codes.delete(code);if(!id_token)throw Error('unknown synthetic code');return {id_token};}};
const proof=async(refreshApi)=>{const x=await refreshApi.begin();const t=(await admin.$queryRawUnsafe("SELECT timezone('UTC',statement_timestamp()) AS now"))[0].now;const proofBytes=Buffer.from(JSON.stringify({schema:'erp4-pilot-acl-review-v1',sourceRoomId:room,aclEpoch:x.aclEpoch,observedCursor:x.priorCursor,observedAt:new Date(t.getTime()-1000).toISOString(),membershipComplete:true,contentDiffReviewed:true,membershipEvidenceHash:'a'.repeat(64),contentDiffEvidenceHash:'b'.repeat(64),members:[{sourceAccountId:'synthetic-source-owner',userAccountId:owner}]}));await refreshApi.complete({proofBytes,signature:sign(null,proofBytes,oidcKey.privateKey)});};
let server,base,access;
const prefix='/pilot/rooms/'+room;
function req(p,{jwt=access,cookie,method='GET',headers={}}={}){return new Promise((resolve,reject)=>{const h={Host:'pilot.invalid',...headers};if(jwt)h['Cf-Access-Jwt-Assertion']=jwt;if(cookie)h.Cookie=cookie;const r=http.request({hostname:'127.0.0.1',port:base,path:p,method,headers:h},res=>{let body='';res.setEncoding('utf8');res.on('data',d=>{body+=d;if(body.length>65536)res.destroy(Error('oversize'));});res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));res.on('error',reject)});r.on('error',reject);r.end();});}
const expect404=async(p,o)=>{const x=await req(p,o);assert.equal(x.status,404);assert.equal(x.body,'{"error":"not_found"}');};
const oneCookie=(r,name)=>{const a=(r.headers['set-cookie']??[]).filter(x=>x.startsWith(name+'='));assert.equal(a.length,1);assert.match(a[0],/; Secure(?:;|$)/);assert.doesNotMatch(a[0],/; Domain=/i);return a[0].split(';')[0]};
async function login(wrong=false,returnTo='/'){const r=await req('/auth/google/start'+(returnTo==='/'?'':'?returnTo='+encodeURIComponent(returnTo)));assert.equal(r.status,303);const u=new URL(r.headers.location);assert.equal(u.origin,'https://accounts.google.com');assert.equal(u.searchParams.get('code_challenge_method'),'S256');const flow=oneCookie(r,'erp4_pilot_flow');const state=u.searchParams.get('state'),nonce=u.searchParams.get('nonce');const code='synthetic-code-'+(++codeSerial);codes.set(code,await google(nonce,{wrong}));const cb=await req('/auth/google/callback?'+new URLSearchParams({code,state}),{cookie:flow});return {cb,flow,state,code};}
try{
 for(const role of roles)await ident(clients[role],role);
 assert.equal(await admin.chatworkRoomImport.count(),0);assert.equal(await admin.chatMessage.count(),0);assert.equal(await admin.authSession.count(),0);assert.equal(await admin.authOidcFlow.count(),0);const empty=await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM public."ChatworkPilotAclState"');assert.equal(empty[0].n,0);
 await admin.userAccount.createMany({data:[{id:owner,userName:owner,active:true},{id:author,userName:author,active:true}]});
 await admin.userIdentity.create({data:{id:'synthetic-owner-identity',userAccountId:owner,providerType:'google_oidc',providerSubject:subject,issuer:'https://accounts.google.com',status:'active'}});
 await admin.chatRoom.create({data:{id:native,type:'private_group',name:native,isOfficial:false}});
 await admin.chatRoomMember.create({data:{roomId:native,userId:owner}});
 await admin.chatworkRoomImport.create({data:{sourceRoomId:room,roomId:native,mode:'mirror',aclEpoch:1n,cursor:'c0',initialWatermark:1735689600n}});
 await admin.chatworkAuthorImport.create({data:{sourceRoomId:room,sourceAuthorId:'synthetic-author-source',userId:author}});
 await admin.$executeRawUnsafe('INSERT INTO public."ChatworkPilotLockScope"("sourceRoomId") VALUES($1)',room);
 await admin.chatMessage.create({data:{id:'synthetic-msg',roomId:native,userId:author,body:'SYNTHETIC-<script>safe</script>',historicalImport:true,createdAt:new Date(1735689600000)}});
 await admin.chatworkPostImport.create({data:{sourceRoomId:room,sourceMessageId:'m1',roomId:native,messageId:'synthetic-msg',sourceAuthorId:'synthetic-author-source',sentSeconds:1735689600n,version:1735689600n,versionHash:'a'.repeat(64),rawHash:'b'.repeat(64),historicalImport:true,deleted:false}});
 const refreshApi=await buildRefreshPilot({prisma:refresh,expectedDatabase:db,expectedRole:db+'_refresh',sourceRoomId:room,trustedReviewPublicKey:oidcKey.publicKey,createPrismaImportDatabase});
 await proof(refreshApi);
 await act('physical synthetic one-room boundary before login',async()=>{
  assert.equal(await admin.chatRoom.count(),1);assert.equal(await admin.chatworkRoomImport.count(),1);assert.equal(await admin.chatMessage.count(),1);assert.equal(await admin.chatworkPostImport.count(),1);assert.equal(await admin.chatworkAuthorImport.count(),1);assert.equal(await admin.chatAttachment.count(),0);
  assert.equal(await admin.authSession.count(),0);assert.equal(await admin.authOidcFlow.count(),0);assert.equal(await admin.userIdentity.count(),1);
  const r=await admin.chatRoom.findUniqueOrThrow({where:{id:native}});assert.equal(r.allowExternalUsers,false);assert.equal(r.allowExternalIntegrations,false);
  const scope=await admin.$queryRawUnsafe('SELECT singleton,"sourceRoomId" FROM public."ChatworkPilotLockScope"');assert.deepEqual(scope,[{singleton:true,sourceRoomId:room}]);
  const [bad]=await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM public."ChatMessage" WHERE "roomId"<>$1 OR "historicalImport"=FALSE',native);assert.equal(bad.n,0);
  const [bad2]=await admin.$queryRawUnsafe('SELECT count(*)::int AS n FROM public."ChatworkPostImport" WHERE "sourceRoomId"<>$1 OR "roomId"<>$2 OR "historicalImport"=FALSE',room,native);assert.equal(bad2.n,0);
  const members=await admin.chatRoomMember.findMany({where:{roomId:native},select:{userId:true,deletedAt:true}});assert.deepEqual(members,[{userId:owner,deletedAt:null}]);
 });
 await act('auth role has no history, identity write, ACL, lock rights',async()=>{
  const [perm]=await admin.$queryRawUnsafe("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname='erp4_pilot_acl_auth'");for(const [k,v] of Object.entries(perm))assert.equal(v,false,k);const [ambient]=await admin.$queryRawUnsafe("SELECT has_schema_privilege('erp4_pilot_acl_auth','public','CREATE') AS create_schema,has_database_privilege('erp4_pilot_acl_auth','erp4_pilot_acl','TEMPORARY') AS temp,pg_has_role('erp4_pilot_acl_auth','erp4_pilot_acl_lock_owner','MEMBER') AS member");assert.deepEqual(ambient,{create_schema:false,temp:false,member:false});await rejected(()=>issuer.$queryRawUnsafe('SELECT body FROM public."ChatMessage" LIMIT 1'));await rejected(()=>issuer.$queryRawUnsafe('SELECT "sourceMessageId" FROM public."ChatworkPostImport" LIMIT 1'));await rejected(()=>read.$queryRawUnsafe('SELECT "codeVerifier" FROM public."AuthOidcFlow" LIMIT 1'));
  await rejected(()=>issuer.$executeRawUnsafe('UPDATE public."UserIdentity" SET status=status'));
  await rejected(()=>issuer.$executeRawUnsafe('UPDATE public."ChatworkPilotAclState" SET status=status'));
  await rejected(()=>issuer.$queryRawUnsafe("SELECT * FROM public.erp4_pilot_lock_room('synthetic-source')"));
  for(const x of [read,refresh,imp])await rejected(()=>x.$executeRawUnsafe('UPDATE public."AuthSession" SET "revokedAt"=NULL'));
 });
 const bff=await buildReadOnlyPilot({prisma:read,expectedDatabase:db,expectedRole:db+'_read',sourceRoomId:room,cookieName:'erp4_pilot_session'});
 server=createOwnerPilotHttp({c,issuer,bff,auth:localAuth,verifyAccess:makeAccessVerifier(c,local)});await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});base=server.address().port;access=await token();
 await act('real RS256 signed Access token negative claims and edge-only read',async()=>{
  await expect404('/',{jwt:null,headers:{'x-user-id':owner}});await expect404('/',{headers:{Host:'wrong.invalid'}});
  for(const jwt of [await token({aud:'wrong'}),await token({iss:'https://wrong.invalid'}),await token({type:'org'}),await token({sub:'wrong'}),await token({email:'other@example.invalid'}),await token({exp:nowSec()-1}),await token({iat:nowSec()-1000}),await token({nbf:nowSec()+120}),await token({},wrongKeys.privateKey)])await expect404('/',{jwt});
  assert.equal((await req('/')).status,200);const script=await req('/pilot-ui.js');assert.equal(script.status,200);assert.ok(!script.body.includes(room));assert.ok(!script.body.includes(owner));await expect404('/auth/status');await expect404('/pilot/messages');await expect404('/pilot/search?q=SYNTHETIC');await expect404('/pilot/messages/m1');const detailShell=await req('/view/m1');assert.equal(detailShell.status,200);assert.match(detailShell.body,/ERP4 1室 Pilot/);assert.doesNotMatch(detailShell.body,/SYNTHETIC-<script>/);await expect404('/view/m1/extra');await expect404(prefix+'/messages');await expect404(prefix+'/messages',{cookie:'erp4_pilot_session='+'x'.repeat(32),headers:{'x-user-id':owner}});await expect404('/auth/sessions');
 });
 await act('existing real Google verifier rejects nonce and OIDC flow replay',async()=>{const x=await login(true);assert.equal(x.cb.status,404);await expect404('/auth/google/callback?'+new URLSearchParams({code:x.code,state:x.state}),{cookie:x.flow});});
 await act('Google state mismatch never issues a session',async()=>{const r=await req('/auth/google/start');const flow=oneCookie(r,'erp4_pilot_flow');await expect404('/auth/google/callback?code=unused&state=wrong',{cookie:flow});assert.equal(await admin.authSession.count(),0);});
 let session;
 await act('signed Google callback and actual Prisma session cookie',async()=>{const x=await login();assert.equal(x.cb.status,303);assert.equal(x.cb.headers.location,'/');session=oneCookie(x.cb,'erp4_pilot_session');assert.match((x.cb.headers['set-cookie']??[]).find(a=>a.startsWith('erp4_pilot_session=')),/; HttpOnly(?:;|$)/);assert.ok(await admin.authSession.count({where:{userAccountId:owner,revokedAt:null}})>0);});
 await act('actual human link continuation uses server-stored target; callback query cannot override it',async()=>{
  const shell=await req('/view/m1');assert.equal(shell.status,200);assert.match(shell.body,/href="\/auth\/google\/start\?returnTo=%2Fview%2Fm1"/);assert.doesNotMatch(shell.body,/SYNTHETIC-<script>/);
  await expect404('/auth/google/start?returnTo=https%3A%2F%2Fevil.invalid');
  await expect404('/auth/google/start?returnTo=%2Fpilot%2Fmessages%2Fm1');
  await expect404('/auth/google/start?returnTo=%2Fview%2Fm1&returnTo=%2F');
  await expect404('/auth/google/callback?code=x&state=y&returnTo=%2Fview%2Fm1');
  const loginResult=await login(false,'/view/m1');assert.equal(loginResult.cb.status,303);assert.equal(loginResult.cb.headers.location,'/view/m1');
  session=oneCookie(loginResult.cb,'erp4_pilot_session');
  const view=await req('/view/m1',{cookie:session});assert.equal(view.status,200);assert.doesNotMatch(view.body,/SYNTHETIC-<script>/);
  const body=await req('/pilot/messages/m1',{cookie:session});assert.equal(body.status,200);assert.equal(JSON.parse(body.body).permalink,prefix+'/messages/m1');
  await expect404('/auth/google/callback?'+new URLSearchParams({code:loginResult.code,state:loginResult.state}),{cookie:loginResult.flow});
 });
 await act('actual HTTP list, search, stable detail, denied generic and other room',async()=>{const detailShell=await req('/view/m1',{cookie:session});assert.equal(detailShell.status,200);assert.doesNotMatch(detailShell.body,/SYNTHETIC-<script>/);const list=await req(prefix+'/messages',{cookie:session});assert.equal(list.status,200);assert.equal(JSON.parse(list.body).items[0].body,'SYNTHETIC-<script>safe</script>');const x=await req(prefix+'/search?q=SYNTHETIC',{cookie:session});assert.equal(x.status,200);const det=await req(prefix+'/messages/m1',{cookie:session});assert.equal(det.status,200);assert.equal(JSON.parse(det.body).permalink,prefix+'/messages/m1');for(const [alias,original] of [['/pilot/messages',prefix+'/messages'],['/pilot/search?q=SYNTHETIC',prefix+'/search?q=SYNTHETIC'],['/pilot/messages/m1',prefix+'/messages/m1']]){const a=await req(alias,{cookie:session}),b=await req(original,{cookie:session});assert.equal(a.status,200);assert.equal(a.body,b.body);}await expect404('/pilot/messages/m1/extra',{cookie:session});await expect404('/pilot/rooms/'+outside+'/messages',{cookie:session});await expect404('/auth/sessions',{cookie:session});});
 await act('actual ACL freeze denies same live authenticated session, fresh proof restores',async()=>{await refreshApi.begin();await expect404(prefix+'/messages',{cookie:session});await expect404('/pilot/messages',{cookie:session});await expect404('/pilot/search?q=SYNTHETIC',{cookie:session});await expect404('/pilot/messages/m1',{cookie:session});await proof(refreshApi);assert.equal((await req(prefix+'/messages',{cookie:session})).status,200);});
 await act('actual expired ACL and inactive canonical identity denied',async()=>{const t=(await admin.$queryRawUnsafe("SELECT timezone('UTC',statement_timestamp()) AS now"))[0].now;await admin.$executeRawUnsafe('UPDATE public."ChatworkPilotAclState" SET "observedAt"=$1,"expiresAt"=$2 WHERE "sourceRoomId"=$3',new Date(t.getTime()-2000),new Date(t.getTime()-1000),room);await expect404(prefix+'/messages',{cookie:session});await expect404('/pilot/messages',{cookie:session});await expect404('/pilot/messages/m1',{cookie:session});await proof(refreshApi);await admin.userAccount.update({where:{id:owner},data:{active:false}});await expect404(prefix+'/messages',{cookie:session});await admin.userAccount.update({where:{id:owner},data:{active:true}});assert.equal((await req(prefix+'/messages',{cookie:session})).status,200);});
 await act('CSRF logout and replay denial',async()=>{const x=await req('/auth/csrf',{cookie:session});assert.equal(x.status,200);const csrf=oneCookie(x,'erp4_pilot_csrf');const tok=JSON.parse(x.body).token;await expect404('/auth/logout',{method:'POST',cookie:session+'; '+csrf,headers:{Origin:'https://evil.invalid','X-Pilot-Csrf':tok}});const done=await req('/auth/logout',{method:'POST',cookie:session+'; '+csrf,headers:{Origin:c.origin,'X-Pilot-Csrf':tok}});assert.equal(done.status,200);await expect404(prefix+'/messages',{cookie:session});await expect404('/pilot/messages',{cookie:session});await expect404('/pilot/messages/m1',{cookie:session});await expect404('/auth/status',{cookie:session});});
 console.log('OWNER_PILOT_REAL_SYNTHETIC_INTEGRATION_PASS');
}finally{if(server)await new Promise(r=>server.close(r));await Promise.allSettled(Object.values(clients).map(x=>x.$disconnect()));}
