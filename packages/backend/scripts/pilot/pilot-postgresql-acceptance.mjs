import assert from 'node:assert/strict';
import { generateKeyPairSync,createHash,sign } from 'node:crypto';
import { readFile,writeFile,realpath } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createPrismaImportDatabase } from '../../dist/adapters/chat/prismaImportTransaction.js';
import { buildReadOnlyPilot,buildRefreshPilot } from './pilot-prisma-bind.mjs';
import { fixedPilotLockAdapter } from './pilot-pg-lock-adapter.mjs';
import { makeSyntheticArchive } from '../chatwork-native-import-synthetic.mjs';
import { verifyArchive } from '../lib/verify-archive-v3.mjs';
import { importVerifiedBatch } from '../lib/importer-v3.mjs';

const phase=process.argv[2], dbName='erp4_pilot_acl', roleName=s=>'erp4_pilot_acl_'+s;
assert.ok(['primary','restore'].includes(phase));
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.GITHUB_REF,'refs/heads/dot/isolated-acl-pg-20261227');
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.ERP4_PILOT_ACL_CONFIRM,'1');
assert.ok(!process.env.SHADOW_DATABASE_URL);
assert.ok(!Object.keys(process.env).some(k=>/^(?:VAPID_|WEB_PUSH_|SMTP_HOST$|SENDGRID_API_KEY$|ERP4_GDRIVE_|CHAT_ATTACHMENT_GDRIVE_)/.test(k)));
const root=await realpath(process.env.ERP4_PILOT_ACL_ROOT);
assert.equal(path.dirname(root),await realpath(process.env.RUNNER_TEMP));
assert.match(path.basename(root),/^erp4-pilot-acl\.[A-Za-z0-9]+$/);
const vars={admin:'DATABASE_URL',read:'ERP4_PILOT_READ_URL',refresh:'ERP4_PILOT_REFRESH_URL',import:'ERP4_PILOT_IMPORT_URL'};
const urls=Object.fromEntries(Object.entries(vars).map(([role,env])=>{
  const u=new URL(process.env[env]??'invalid:');
  assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'127.0.0.1');
  assert.equal(u.username,roleName(role));assert.equal(u.pathname,'/'+dbName);
  assert.match(u.password,/^[a-f0-9]{64}$/);assert.match(u.port,/^[1-9]\d*$/);
  assert.equal(u.search,'?schema=public');assert.equal(u.hash,'');
  return [role,u];
}));
assert.equal(new Set(Object.values(urls).map(u=>u.port)).size,1);
assert.equal(new Set(Object.values(urls).map(u=>u.password)).size,4);

const clients={};let server;
const room='90001', other='90002', native='synthetic-acl-room', nativeOther='synthetic-acl-room-other';
const viewer='synthetic-viewer',outsider='synthetic-outsider',author='synthetic-author',inactive='synthetic-inactive';
const token='AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQq01234567890123';
const otherToken='012345678901234567890123456789012345678901234';
const issued=new Date(), sha=s=>createHash('sha256').update(s).digest('hex');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const reportFile=path.join(root,'expected.synthetic.json');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};};
const serial=v=>JSON.parse(JSON.stringify(v,(_,x)=>typeof x==='bigint'?x.toString():x));
const q=(p,s,...args)=>p.$queryRawUnsafe(s,...args), e=(p,s,...args)=>p.$executeRawUnsafe(s,...args);
const expectedRole=s=>roleName(s);
const prefix='/pilot/rooms/'+room;
const expectedIds=['501','502'];
let count=0;
const check=async(label,fn)=>{await fn();count++;console.log(label+': PASS')};
function sqlState(err,want){
  const obj=err?.meta?.driverAdapterError?.cause;
  const codes=[err?.code,err?.meta?.code,err?.cause?.code,obj?.originalCode,obj?.code,err?.cause?.originalCode];
  return codes.includes(want)||new RegExp('(?:^|\\W)'+want+'(?:\\W|$)').test(String(err?.message??''));
}
const rejectsSql=(op,state)=>assert.rejects(op,err=>sqlState(err,state));
async function status(admin){
 const rows=await q(admin,'SELECT * FROM public."ChatworkPilotAclState" WHERE "sourceRoomId"=$1',room);
 return rows[0]??null;
}
async function binding(admin){
 const r=await admin.chatworkRoomImport.findUniqueOrThrow({where:{sourceRoomId:room}});
 return {epoch:Number(r.aclEpoch),cursor:r.cursor};
}
async function dbClock(admin){
 const r=await q(admin,"SELECT timezone('UTC',statement_timestamp()) AS now");
 assert.ok(r[0]?.now instanceof Date);return r[0].now;
}
async function signedProof(admin,epoch,cursor,extra={}){
 const current=await dbClock(admin);
 const bytes=Buffer.from(JSON.stringify({schema:'erp4-pilot-acl-review-v1',sourceRoomId:room,aclEpoch:epoch,observedCursor:cursor,
  observedAt:new Date(current.getTime()-1000).toISOString(),membershipComplete:true,contentDiffReviewed:true,
  membershipEvidenceHash:'a'.repeat(64),contentDiffEvidenceHash:'b'.repeat(64),members:[{sourceAccountId:'91001',userAccountId:viewer}],...extra}));
 return {proofBytes:bytes,signature:sign(null,bytes,privateKey)};
}
async function seed(admin){
 const {trusted}=makeSyntheticArchive();
 assert.equal(trusted.sourceRoomId,room);assert.equal(trusted.initialCursor,'c0');
 await admin.userAccount.createMany({data:[viewer,outsider,author,inactive].map(id=>({id,userName:id,active:id!==inactive}))});
 await admin.chatRoom.createMany({data:[native,nativeOther].map(id=>({id,type:'private_group',name:id,isOfficial:false}))});
 await admin.chatRoomMember.createMany({data:[{roomId:native,userId:viewer},{roomId:native,userId:outsider},{roomId:nativeOther,userId:outsider}]});
 await admin.chatworkRoomImport.create({data:{sourceRoomId:room,roomId:native,mode:'mirror',aclEpoch:1n,cursor:'c0',initialWatermark:BigInt(trusted.initialWatermark)}});
 await admin.chatworkRoomImport.create({data:{sourceRoomId:other,roomId:nativeOther,mode:'mirror',aclEpoch:1n,cursor:'other-c0',initialWatermark:BigInt(trusted.initialWatermark)}});
 await admin.chatworkAuthorImport.createMany({data:[room,other].map(sourceRoomId=>({sourceRoomId,sourceAuthorId:'8001',userId:author}))});
 await e(admin,'INSERT INTO public."ChatworkPilotLockScope"("sourceRoomId") VALUES($1)',room);
 const expiry=new Date(issued.getTime()+3600*1000);
 for(const [user,tok] of [[viewer,token],[outsider,otherToken]]){
  const id='synthetic-identity-'+user,subject='synthetic-subject-'+user;
  await admin.userIdentity.create({data:{id,userAccountId:user,providerType:'google_oidc',providerSubject:subject,issuer:'https://synthetic.invalid',status:'active'}});
  await admin.authSession.create({data:{sessionTokenHash:sha(tok),userAccountId:user,userIdentityId:id,providerType:'google_oidc',issuer:'https://synthetic.invalid',providerSubject:subject,expiresAt:expiry,idleExpiresAt:expiry}});
 }
}
async function seedReadFilters(admin){
 const source=await admin.chatworkPostImport.findUniqueOrThrow({where:{sourceRoomId_sourceMessageId:{sourceRoomId:room,sourceMessageId:'501'}}});
 const sent=source.sentSeconds+1n;
 async function direct(src,rm,id,body,flags={}){
  const mid='fixture-native-'+id, deleted=Boolean(flags.deleted), historicalImport=flags.historicalImport??true;
  await admin.chatMessage.create({data:{id:mid,roomId:rm,userId:author,body,historicalImport,createdAt:new Date(Number(sent)*1000)}});
  await admin.chatworkPostImport.create({data:{sourceRoomId:src,sourceMessageId:id,roomId:rm,messageId:mid,sourceAuthorId:'8001',sentSeconds:sent,
    parentSourceMessageId:flags.parent??null,version:sent,versionHash:'a'.repeat(64),rawHash:'b'.repeat(64),historicalImport,deleted}});
  if(flags.attached)await admin.chatAttachment.create({data:{messageId:mid,provider:'local',providerKey:'fixture-attachment-only',originalName:'fixture.txt'}});
 }
 // Direct synthetic filter fixtures, not evidence that importer supports attachments/replies/delta.
 await direct(room,native,'502','second synthetic-native-import-marker',{parent:'501'});
 await direct(room,native,'503','deleted marker',{deleted:true});
 await direct(room,native,'504','attached marker',{attached:true});
 await direct(room,native,'505','synthetic non-historical marker',{historicalImport:false});
 await direct(other,nativeOther,'999','other room synthetic-native-import-marker');
 await admin.chatMessage.create({data:{id:'fixture-ordinary',roomId:native,userId:author,body:'ordinary marker'}});
}
function signedImport(epoch){
 const {archive,trusted}=makeSyntheticArchive();
 // Use real source fixture and re-sign exact edited manifest with a synthetic key.
 // This is still initial-complete, NOT a proof of incremental ingestion support.
 const m=JSON.parse(archive.manifestBytes);m.aclEpoch=epoch;
 const bytes=Buffer.from(JSON.stringify(m)),keys=generateKeyPairSync('ed25519');
 const verified=verifyArchive({...archive,manifestBytes:bytes,signature:sign(null,bytes,keys.privateKey)},
  {...trusted,aclEpoch:epoch,publicKey:keys.publicKey});
 return {...verified.input,evidence:verified.evidence};
}
async function fetchPilot(p,expected=200,tok=token,method='GET'){
 const headers={'x-user-id':viewer};
 if(tok)headers.cookie='erp4_session='+tok;
 const r=await fetch('http://127.0.0.1:'+server.address().port+p,{method,headers});
 assert.equal(r.status,expected,p);assert.equal(r.headers.get('cache-control'),'no-store');
 const b=await r.json();
 if(expected===404)assert.deepEqual(b,{error:'not_found'});
 return b;
}
async function denyAll(tok=token){
 await fetchPilot(prefix+'/messages',404,tok);await fetchPilot(prefix+'/search?q=marker',404,tok);await fetchPilot(prefix+'/messages/501',404,tok);
}
async function readWorks(){
 assert.deepEqual((await fetchPilot(prefix+'/messages')).items.map(r=>r.sourceMessageId),expectedIds);
 const p=await fetchPilot(prefix+'/messages/502');
 assert.equal(p.parentSourceMessageId,'501');
 assert.equal(p.permalink,prefix+'/messages/502');
}
async function roleNegatives(admin,reader,refresh,importer){
 const roles=await q(admin,"SELECT rolname,rolsuper,rolcreaterole,rolcreatedb,rolinherit,rolcanlogin,rolreplication,rolbypassrls FROM pg_catalog.pg_roles WHERE rolname LIKE 'erp4_pilot_acl_%' ORDER BY rolname");
 for(const suffix of ['read','refresh','import','lock_owner']){
  const v=roles.find(x=>x.rolname===roleName(suffix));assert.ok(v);
  for(const field of ['rolsuper','rolcreaterole','rolcreatedb','rolinherit','rolreplication','rolbypassrls'])assert.equal(v[field],false,field);
  assert.equal(v.rolcanlogin,suffix!=='lock_owner');
  const access=await q(admin,"SELECT pg_catalog.has_schema_privilege($1::name,'public','CREATE') AS create_schema,pg_catalog.has_database_privilege($1::name,'erp4_pilot_acl','TEMPORARY') AS temp",roleName(suffix));
  assert.equal(access[0].create_schema,false);assert.equal(access[0].temp,false);
  const membership=await q(admin,'SELECT pg_catalog.pg_has_role($1::name,$2::name,\'MEMBER\') AS member',roleName(suffix),roleName('lock_owner'));
  if(suffix!=='lock_owner')assert.equal(membership[0].member,false);
 }
 const proc=await q(admin,"SELECT p.proname,p.prosecdef,pg_catalog.pg_get_userbyid(p.proowner) AS owner,p.proconfig FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('erp4_pilot_lock_room','erp4_pilot_lock_canonical','erp4_pilot_lock_author')");
 const [ambient]=await q(admin,"SELECT count(*)::int AS n FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f'::\"char\",p.proowner))) a WHERE n.nspname='public' AND p.proname IN ('erp4_pilot_lock_room','erp4_pilot_lock_canonical','erp4_pilot_lock_author') AND a.grantee=0 AND a.privilege_type='EXECUTE'");
 assert.equal(ambient.n,0);assert.equal(proc.length,3);
 for(const v of proc){assert.equal(v.prosecdef,true);assert.equal(v.owner,roleName('lock_owner'));assert.ok(v.proconfig?.includes('search_path=pg_catalog, pg_temp'));}
 // Negative controls on real credentials; explicit SQLSTATE 42501 only.
 await rejectsSql(()=>e(reader,'UPDATE public."ChatMessage" SET body=body WHERE false'),'42501');
 await rejectsSql(()=>e(reader,'DELETE FROM public."ChatMessage" WHERE false'),'42501');
 await rejectsSql(()=>e(reader,'INSERT INTO public."ChatMessage"(id) VALUES(\'must-not-write\')'),'42501');
 await rejectsSql(()=>q(reader,'SELECT "providerKey" FROM public."ChatAttachment"'),'42501');
 await rejectsSql(()=>q(reader,'SELECT * FROM public."KnowledgeShare" LIMIT 1'),'42501');
 await rejectsSql(()=>q(reader,'SELECT * FROM public."AppNotification" LIMIT 1'),'42501');
 await rejectsSql(()=>q(reader,'SELECT * FROM public."AccountingIcsExportLog" LIMIT 1'),'42501');
 await rejectsSql(()=>q(reader,'SELECT * FROM public.erp4_pilot_lock_room($1)',room),'42501');
 await rejectsSql(()=>e(refresh,'UPDATE public."ChatRoom" SET id=id WHERE false'),'42501');
 await rejectsSql(()=>e(refresh,'UPDATE public."UserAccount" SET id=id WHERE false'),'42501');
 await rejectsSql(()=>e(refresh,'UPDATE public."ChatMessage" SET body=body WHERE false'),'42501');
 await rejectsSql(()=>e(refresh,'UPDATE public."ChatworkPilotLockScope" SET singleton=singleton WHERE false'),'42501');
 await rejectsSql(()=>q(refresh,'SELECT * FROM public.erp4_pilot_lock_author($1,$2)',room,'8001'),'42501');
 await rejectsSql(()=>e(importer,'UPDATE public."ChatworkPilotAclState" SET status=status WHERE false'),'42501');
 await rejectsSql(()=>e(importer,'UPDATE public."ChatworkAuthorImport" SET "sourceAuthorId"="sourceAuthorId" WHERE false'),'42501');
 await rejectsSql(()=>q(importer,'SELECT * FROM public.erp4_pilot_lock_canonical($1,$2)',room,viewer),'42501');
 await rejectsSql(()=>e(refresh,'SET ROLE erp4_pilot_acl_lock_owner'),'42501');
 assert.equal((await q(refresh,'SELECT * FROM public.erp4_pilot_lock_room($1)',other)).length,0);
 assert.equal((await q(refresh,'SELECT * FROM public.erp4_pilot_lock_canonical($1,$2)',other,viewer)).length,0);
 assert.equal((await q(importer,'SELECT * FROM public.erp4_pilot_lock_author($1,$2)',other,'8001')).length,0);
 const actual=await q(refresh,'SELECT current_setting(\'TimeZone\') AS zone');assert.equal(actual[0].zone,'UTC');
}

try{
 for(const [role,url] of Object.entries(urls)){
  clients[role]=new PrismaClient({adapter:new PrismaPg({connectionString:url.toString()})});
  const [identity]=await q(clients[role],'SELECT current_database() AS db,current_user AS role');
  assert.equal(identity.db,dbName);assert.equal(identity.role,expectedRole(role));
 }
 const {admin,read:reader,refresh:refClient,import:importer}=clients;
 if(phase==='primary')await seed(admin);
 server=await buildReadOnlyPilot({prisma:reader,expectedDatabase:dbName,expectedRole:expectedRole('read'),sourceRoomId:room});
 await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 const lockAdapter=role=>p=>fixedPilotLockAdapter({prisma:p,createPrismaImportDatabase,sourceRoomId:room,role});
 const refresh=await buildRefreshPilot({prisma:refClient,expectedDatabase:dbName,expectedRole:expectedRole('refresh'),sourceRoomId:room,trustedReviewPublicKey:publicKey,createPrismaImportDatabase:lockAdapter('refresh')});
 const importerDb=lockAdapter('import')(importer);
 const isolated=async db=>db.transaction(async tx=>assert.equal((await tx.query("SELECT current_setting('transaction_isolation') AS level")).rows[0].level,'serializable'));
 await check('Role restrictions, definer ownership/pin and UTC',()=>roleNegatives(admin,reader,refClient,importer));
 await check('Actual adapter isolation',async()=>{await isolated(lockAdapter('refresh')(refClient));await isolated(importerDb);});
 if(phase==='primary'){
  const raw=await buildRefreshPilot({prisma:refClient,expectedDatabase:dbName,expectedRole:expectedRole('refresh'),sourceRoomId:room,trustedReviewPublicKey:publicKey,createPrismaImportDatabase});
  await check('Baseline direct row-lock under least privilege rejected (known blocker)',async()=>{
   await rejectsSql(()=>raw.begin(),'42501');
   assert.equal(await status(admin),null);assert.deepEqual(await binding(admin),{epoch:1,cursor:'c0'});
  });
  let e2;
  await check('Scoped refresh begin; closed reads',async()=>{
   e2=(await refresh.begin()).aclEpoch;assert.equal(e2,2);assert.equal((await status(admin)).status,'pending');await denyAll();
  });
  const input=signedImport(e2);
  await check('Actual import rollback on beforeCommit',async()=>{
   await assert.rejects(()=>importVerifiedBatch(importerDb,input,{beforeCommit:()=>{throw Error('PILOT_SYNTHETIC_ABORT')}}),/PILOT_SYNTHETIC_ABORT/);
   assert.deepEqual(await binding(admin),{epoch:e2,cursor:'c0'});
   assert.equal(await admin.chatworkPostImport.count({where:{sourceRoomId:room}}),0);
   assert.equal(await admin.chatworkImportBatch.count({where:{sourceRoomId:room}}),0);
   assert.equal(await admin.chatworkImportEvidence.count({where:{sourceRoomId:room}}),0);
   await denyAll();
  });
  await check('Actual two transactions: freeze waits for import then retry if serialized',async()=>{
   const locked=deferred(),release=deferred();
   const imported=importVerifiedBatch(importerDb,input,{beforeCommit:async()=>{locked.resolve();await release.promise;}});
   // Handle failure prior to barrier, no dangling promises.
   const a=imported.then(result=>({ok:true,result}),error=>({ok:false,error}));
   const started=await Promise.race([locked.promise.then(()=>true),a.then(()=>false),pause(5000).then(()=>false)]);
   let b;
   try{
    assert.equal(started,true,'import never reached in-transaction cursor write');
    // A committed close is visible even while the in-progress import is not.
    await denyAll();
    b=refresh.begin().then(result=>({ok:true,result}),error=>({ok:false,error}));
    const until=Date.now()+5000;let observed=false;
    while(Date.now()<until){
     const rows=await q(admin,"SELECT pid FROM pg_catalog.pg_stat_activity WHERE usename='erp4_pilot_acl_refresh' AND wait_event_type='Lock'");
     if(rows.length){observed=true;break;}await pause(40);
    }
    assert.equal(observed,true,'did not observe actual PostgreSQL lock wait');
   }finally{release.resolve();}
   const ar=await a;assert.equal(ar.ok,true);assert.equal(ar.result.inserted,1);
   const br=await b;
   if(!br.ok){
    assert.ok(br.error?.code==='P2034'||sqlState(br.error,'40001'),'unexpected conflict failure');
    assert.equal((await refresh.begin()).aclEpoch,e2+1);
   } else assert.equal(br.result.aclEpoch,e2+1);
   assert.deepEqual(await binding(admin),{epoch:e2+1,cursor:'c1'});
   assert.equal((await status(admin)).status,'pending');await denyAll();
  });
  await seedReadFilters(admin);
  let b=await binding(admin);
  await check('Malformed/current signed ACL and partial-members rollback',async()=>{
   const bad=await signedProof(admin,b.epoch,b.cursor);bad.proofBytes[0]=0;
   await assert.rejects(()=>refresh.complete(bad),/UNVERIFIED_PROOF/);
   const wrong=[
     [{membershipComplete:false},/INVALID_PROOF/],[{contentDiffReviewed:false},/INVALID_PROOF/],
     [{sourceRoomId:other},/INVALID_PROOF/],[{aclEpoch:e2},/ROOM_EPOCH_CURSOR_CHANGED/],
     [{observedCursor:'wrong'},/ROOM_EPOCH_CURSOR_CHANGED/],
     [{observedAt:new Date(Date.now()-20*60000).toISOString()},/PROOF_NOT_CURRENT/],
     [{observedAt:new Date(Date.now()+60000).toISOString()},/PROOF_NOT_CURRENT/],
     [{members:[{sourceAccountId:'91001',userAccountId:viewer},{sourceAccountId:'91002',userAccountId:viewer}]},/AMBIGUOUS_MEMBER/],
     [{members:[{sourceAccountId:'91001',userAccountId:viewer},{sourceAccountId:'91002',userAccountId:inactive}]},/CANONICAL_ACCOUNT_INVALID/]
   ];
   for(const [extra,err] of wrong){const p=await signedProof(admin,b.epoch,b.cursor,extra);await assert.rejects(()=>refresh.complete(p),err);}
   assert.equal((await status(admin)).status,'pending');
   const [rows]=await q(admin,'SELECT count(*)::int AS n FROM public."ChatworkPilotAclMember" WHERE "sourceRoomId"=$1 AND "aclEpoch"=$2',room,b.epoch);
   assert.equal(rows.n,0);await denyAll();
  });
  let proof=await signedProof(admin,b.epoch,b.cursor);
  await check('Current complete proof opens exact source / actual Prisma HTTP',async()=>{
   await refresh.complete(proof);assert.equal((await status(admin)).status,'ready');await readWorks();
   await assert.rejects(()=>refresh.complete(proof),/NOT_PENDING/);
  });
  await check('Search, pagination, original text and URI guards',async()=>{
   assert.deepEqual((await fetchPilot(prefix+'/search?q=SYNTHETIC-NATIVE-IMPORT-MARKER')).items.map(i=>i.sourceMessageId),expectedIds);
   const first=await fetchPilot(prefix+'/messages?limit=1');assert.equal(first.next.afterId,'501');
   assert.deepEqual((await fetchPilot(prefix+'/messages?afterSent='+first.next.afterSent+'&afterId='+first.next.afterId)).items.map(i=>i.sourceMessageId),['502']);
   assert.deepEqual((await fetchPilot(prefix+'/search?q=not-found')).items,[]);
   assert.deepEqual((await fetchPilot(prefix+'/search?q=synthetic%20non-historical%20marker')).items,[]);
   await fetchPilot(prefix+'/messages/505',404);
   assert.deepEqual((await fetchPilot(prefix+'/search?q='+encodeURIComponent("' OR 1=1 --"))).items,[]);
   for(const p of ['/pilot/rooms/'+other+'/messages','/chat-rooms/'+native+'/messages','/notifications','/attachments/any','/knowledge','/healthz',prefix+'/messages/503',prefix+'/messages/504',prefix+'/messages/fixture-ordinary',prefix+'/messages?limit=99',prefix+'/search?q=a&q=b',prefix+'/messages?afterSent=1'])await fetchPilot(p,404);
   await fetchPilot(prefix+'/messages',404,token,'POST');await denyAll('');await denyAll(otherToken);
   await fetchPilot(prefix+'/messages',404,token+'; erp4_session='+otherToken);
  });
  await check('Database constraints/trigger reject broadening and stale cursor updates',async()=>{
   await rejectsSql(()=>e(admin,'UPDATE public."ChatworkPilotAclState" SET "expiresAt"="observedAt"+interval \'901 seconds\' WHERE "sourceRoomId"=$1',room),'23514');
   await rejectsSql(()=>e(admin,'INSERT INTO public."ChatworkPilotAclMember" VALUES($1,$2,$3,$4)',room,b.epoch,'91002',viewer),'23505');
   await rejectsSql(()=>e(importer,'UPDATE public."ChatworkRoomImport" SET cursor=$1 WHERE "sourceRoomId"=$2','unexpected',room),'P0001');
   assert.deepEqual(await binding(admin),b);await readWorks();
  });
  await check('Live direct membership, account, identity and session revocation',async()=>{
   const fakeTime=await dbClock(admin);
   const prevSession=await admin.authSession.findUniqueOrThrow({where:{sessionTokenHash:sha(token)}});
   const prevIdentity=await admin.userIdentity.findUniqueOrThrow({where:{id:'synthetic-identity-'+viewer}});
   const ops=[
    [()=>admin.chatRoomMember.update({where:{roomId_userId:{roomId:native,userId:viewer}},data:{deletedAt:fakeTime}}),()=>admin.chatRoomMember.update({where:{roomId_userId:{roomId:native,userId:viewer}},data:{deletedAt:null}})],
    [()=>admin.userAccount.update({where:{id:viewer},data:{active:false}}),()=>admin.userAccount.update({where:{id:viewer},data:{active:true}})],
    [()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{status:'inactive'}}),()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{status:'active'}})],
    [()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{issuer:'https://wrong.invalid'}}),()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{issuer:'https://synthetic.invalid'}})],
    [()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{revokedAt:fakeTime}}),()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{revokedAt:null}})],
    [()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{expiresAt:fakeTime}}),()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{expiresAt:prevSession.expiresAt}})],
    [()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{idleExpiresAt:fakeTime}}),()=>admin.authSession.update({where:{sessionTokenHash:sha(token)},data:{idleExpiresAt:prevSession.idleExpiresAt}})],
    [()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{effectiveUntil:fakeTime}}),()=>admin.userIdentity.update({where:{id:'synthetic-identity-'+viewer},data:{effectiveUntil:prevIdentity.effectiveUntil}})],
    [()=>admin.chatRoom.update({where:{id:native},data:{allowExternalUsers:true}}),()=>admin.chatRoom.update({where:{id:native},data:{allowExternalUsers:false}})],
    [()=>admin.chatRoom.update({where:{id:native},data:{allowExternalIntegrations:true}}),()=>admin.chatRoom.update({where:{id:native},data:{allowExternalIntegrations:false}})],
    [()=>admin.chatworkRoomImport.update({where:{sourceRoomId:room},data:{mode:'cutover'}}),()=>admin.chatworkRoomImport.update({where:{sourceRoomId:room},data:{mode:'mirror'}})],
    [()=>admin.chatworkRoomImport.update({where:{sourceRoomId:room},data:{aclEpoch:BigInt(b.epoch+1)}}),()=>admin.chatworkRoomImport.update({where:{sourceRoomId:room},data:{aclEpoch:BigInt(b.epoch)}})],
    [()=>e(admin,'UPDATE public."ChatworkPilotAclState" SET "observedCursor"=$1 WHERE "sourceRoomId"=$2','stale',room),()=>e(admin,'UPDATE public."ChatworkPilotAclState" SET "observedCursor"=$1 WHERE "sourceRoomId"=$2',b.cursor,room)]
   ];
   for(const [mutate,restore] of ops){await mutate();try{await denyAll();}finally{await restore();}}
   const s=await status(admin),expired=await dbClock(admin);
   await e(admin,'UPDATE public."ChatworkPilotAclState" SET "observedAt"=$1,"expiresAt"=$2 WHERE "sourceRoomId"=$3',new Date(expired.getTime()-15*60000),expired,room);
   try{await denyAll();}finally{await e(admin,'UPDATE public."ChatworkPilotAclState" SET "observedAt"=$1,"expiresAt"=$2 WHERE "sourceRoomId"=$3',s.observedAt,s.expiresAt,room);}
   await readWorks();assert.equal((await binding(admin)).epoch,b.epoch);
  });
  await check('Source membership changed: old member denied after a newly reviewed epoch',async()=>{
   const moved=await refresh.begin();await denyAll();
   const otherProof=await signedProof(admin,moved.aclEpoch,moved.priorCursor,{members:[{sourceAccountId:'91002',userAccountId:outsider}]});
   await refresh.complete(otherProof);await denyAll();
   assert.deepEqual((await fetchPilot(prefix+'/messages',200,otherToken)).items.map(x=>x.sourceMessageId),expectedIds);
   const restored=await refresh.begin();await denyAll(otherToken);
   b=await binding(admin);assert.equal(b.epoch,restored.aclEpoch);
   proof=await signedProof(admin,b.epoch,b.cursor);await refresh.complete(proof);
   await readWorks();await denyAll(otherToken);
  });
  await check('Read before/after committed freeze, old proof denied, prepare closed dump',async()=>{
   // Hold the real refresh transaction after its ACL state write but before COMMIT.
   // The ordinary read is a different connection: it can see the old authorized
   // snapshot until commit. Do not claim previously delivered bytes are revoked.
   const reached=deferred(),release=deferred();
   const holdAdapter=p=>({transaction:fn=>lockAdapter('refresh')(p).transaction(tx=>fn({
    async query(sql,args=[]){
     const res=await tx.query(sql,args);
     if(sql.startsWith('INSERT INTO "ChatworkPilotAclState"')){reached.resolve();await release.promise;}
     return res;
    }
   }))});
   const held=await buildRefreshPilot({prisma:refClient,expectedDatabase:dbName,expectedRole:expectedRole('refresh'),sourceRoomId:room,trustedReviewPublicKey:publicKey,createPrismaImportDatabase:holdAdapter});
   const pending=held.begin().then(result=>({ok:true,result}),error=>({ok:false,error}));
   try{
    assert.equal(await Promise.race([reached.promise.then(()=>true),pending.then(()=>false),pause(5000).then(()=>false)]),true);
    await readWorks();
   }finally{release.resolve();}
   const done=await pending;assert.equal(done.ok,true);assert.equal(done.result.aclEpoch,b.epoch+1);
   await denyAll();
   await assert.rejects(()=>refresh.complete(proof),/ROOM_EPOCH_CURSOR_CHANGED/);
   const snapshot=serial({binding:await binding(admin),acl:await status(admin),
    posts:await admin.chatworkPostImport.findMany({where:{sourceRoomId:room},orderBy:{sourceMessageId:'asc'}})});
   await writeFile(reportFile,JSON.stringify(snapshot),{flag:'wx'});
   assert.equal(snapshot.acl.status,'pending');
  });
  console.log('PILOT_ACL_PG_PRIMARY_PASS groups='+count);
 }else{
  await check('Independent restored closed DB exact mapping / body cannot be read before fresh proof',async()=>{
   const snapshot=serial({binding:await binding(admin),acl:await status(admin),
    posts:await admin.chatworkPostImport.findMany({where:{sourceRoomId:room},orderBy:{sourceMessageId:'asc'}})});
   assert.deepEqual(snapshot,JSON.parse(await readFile(reportFile,'utf8')));assert.equal(snapshot.acl.status,'pending');
   await denyAll();
  });
  await check('Fresh restore-side proof and stable permalink; outsider still denied',async()=>{
   const b=await binding(admin),p=await signedProof(admin,b.epoch,b.cursor);
   await refresh.complete(p);await readWorks();await denyAll(otherToken);
   const closed=await refresh.begin();assert.equal(closed.aclEpoch,b.epoch+1);await denyAll();
  });
  console.log('PILOT_ACL_PG_RESTORE_PASS groups='+count);
 }
}finally{
 if(server)await new Promise(r=>server.close(r));
 await Promise.allSettled(Object.values(clients).map(c=>c.$disconnect()));
}
