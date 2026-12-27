import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createAclRefresh} from './pilot-acl-refresh.mjs';
import {buildRefreshPilot} from './pilot-prisma-bind.mjs';
// The application's baseline Node20 does not provide node:sqlite. Only this
// extra fixture is explicitly skipped there; a dedicated Node24 CI job runs it.
if (process.versions.node.split('.')[0]==='20' && process.env.ERP4_PILOT_REQUIRE_SQLITE!=='1') {
  test('required Node24 pilot fixture', {skip:'node:sqlite unavailable in Node20; dedicated Node24 job is required'}, ()=>{});
} else {
const {DatabaseSync}=await import('node:sqlite');
const raw=new DatabaseSync(':memory:');
let now='2026-12-27T00:00:00.000Z';
raw.function('statement_timestamp',()=>now);raw.function('timezone',(_,ts)=>ts);
raw.exec(`
CREATE TABLE "ChatworkRoomImport"("sourceRoomId" TEXT PRIMARY KEY,"roomId" TEXT,mode TEXT,"aclEpoch" INTEGER,cursor TEXT);
CREATE TABLE "ChatRoom"(id TEXT PRIMARY KEY,"deletedAt" TEXT,"allowExternalUsers" INTEGER,"allowExternalIntegrations" INTEGER);
CREATE TABLE "ChatworkPilotAclState"("sourceRoomId" TEXT PRIMARY KEY,"aclEpoch" INTEGER,status TEXT,"observedCursor" TEXT,"observedAt" TEXT,"expiresAt" TEXT,"proofHash" TEXT);
CREATE TABLE "ChatworkPilotAclMember"("sourceRoomId" TEXT,"aclEpoch" INTEGER,"sourceAccountId" TEXT,"userAccountId" TEXT,PRIMARY KEY("sourceRoomId","aclEpoch","sourceAccountId"),UNIQUE("sourceRoomId","aclEpoch","userAccountId"));
CREATE TABLE "UserAccount"(id TEXT PRIMARY KEY,active INTEGER,"deletedAt" TEXT);
INSERT INTO "ChatworkRoomImport" VALUES('ROOM1','native1','mirror',1,'c1'),('ROOM2','native2','mirror',4,'x1');
INSERT INTO "ChatRoom" VALUES('native1',NULL,0,0),('native2',NULL,0,0);
INSERT INTO "UserAccount" VALUES('u1',1,NULL),('u2',1,NULL),('inactive',0,NULL);
`);
// SQLite adaptation only for test: omit PostgreSQL row locks, coerce SQL bools
// in result to match Prisma, bind Date as ISO. Actual PostgreSQL migration,
// trigger and SERIALIZABLE lock semantics are NOT tested here.
const db={transaction:async fn=>{
 raw.exec('BEGIN');
 try{
 const result=await fn({query:async(sql,params=[])=>{
   const st=raw.prepare(sql.replace(/ FOR UPDATE(?: OF b,r)?$/,'').replace(/ FOR SHARE$/,''));
   const bindings=Object.fromEntries(params.map((v,i)=>['$'+(i+1),v instanceof Date?v.toISOString():v]));
   if(/^SELECT /i.test(sql))return {rows:st.all(bindings).map(r=>{
     if(Object.hasOwn(r,'allowExternalUsers')){r.allowExternalUsers=Boolean(r.allowExternalUsers);r.allowExternalIntegrations=Boolean(r.allowExternalIntegrations);}
     if(Object.hasOwn(r,'now'))r.now=new Date(r.now);
     return r;
   })};
   return {rows:[],affectedRows:st.run(bindings).changes};
 }});
 raw.exec('COMMIT');return result;
 }catch(e){raw.exec('ROLLBACK');throw e;}
}};
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const refresh=createAclRefresh({db,sourceRoomId:'ROOM1',trustedReviewPublicKey:publicKey});
const state=()=>raw.prepare('SELECT * FROM "ChatworkPilotAclState" WHERE "sourceRoomId"=\'ROOM1\'').get();
const count=()=>raw.prepare('SELECT count(*) AS n FROM "ChatworkPilotAclMember"').get().n;
let n=0;
async function check(label,fn){await fn();n++;console.log(label+': PASS');}
function proof(p){
 const bytes=Buffer.from(JSON.stringify({schema:'erp4-pilot-acl-review-v1',sourceRoomId:'ROOM1',
  aclEpoch:2,observedCursor:'c1',observedAt:'2026-12-26T23:59:00.000Z',membershipComplete:true,
  contentDiffReviewed:true,membershipEvidenceHash:'a'.repeat(64),contentDiffEvidenceHash:'b'.repeat(64),members:[{sourceAccountId:'s1',userAccountId:'u1'}],...p}));
 return {proofBytes:bytes,signature:sign(null,bytes,privateKey)};
}
await check('freeze increments epoch and closes',async()=>{assert.equal((await refresh.begin()).aclEpoch,2);assert.equal(state().status,'pending');assert.equal(state().observedCursor,null);});
await check('tampered signed review rejected',async()=>{const p=proof({});p.proofBytes[0]=0;await assert.rejects(refresh.complete(p),/UNVERIFIED_PROOF/);assert.equal(state().status,'pending');});
await check('incomplete collection rejected',async()=>{await assert.rejects(refresh.complete(proof({membershipComplete:false})),/INVALID_PROOF/);});
await check('wrong room rejected',async()=>{await assert.rejects(refresh.complete(proof({sourceRoomId:'ROOM2'})),/INVALID_PROOF/);});
await check('stale or different epoch rejected',async()=>{await assert.rejects(refresh.complete(proof({aclEpoch:1})),/ROOM_EPOCH_CURSOR_CHANGED/);});
await check('wrong cursor rejected',async()=>{await assert.rejects(refresh.complete(proof({observedCursor:'wrong'})),/ROOM_EPOCH_CURSOR_CHANGED/);});
await check('expired proof rejected',async()=>{await assert.rejects(refresh.complete(proof({observedAt:'2026-12-26T23:40:00.000Z'})),/PROOF_NOT_CURRENT/);});
await check('future proof rejected',async()=>{await assert.rejects(refresh.complete(proof({observedAt:'2026-12-27T00:01:00.000Z'})),/PROOF_NOT_CURRENT/);});
await check('alias duplicate rejected',async()=>{await assert.rejects(refresh.complete(proof({members:[{sourceAccountId:'s1',userAccountId:'u1'},{sourceAccountId:'s2',userAccountId:'u1'}]})),/AMBIGUOUS_MEMBER/);});
await check('second invalid account rolls back first member',async()=>{await assert.rejects(refresh.complete(proof({members:[{sourceAccountId:'s1',userAccountId:'u1'},{sourceAccountId:'s2',userAccountId:'inactive'}]})),/CANONICAL_ACCOUNT_INVALID/);assert.equal(count(),0);assert.equal(state().status,'pending');});
await check('complete current cursor and active canonical mapping',async()=>{await refresh.complete(proof({}));assert.equal(state().status,'ready');assert.equal(count(),1);});
await check('ready cannot be overwritten by replay',async()=>{await assert.rejects(refresh.complete(proof({})),/NOT_PENDING/);assert.equal(count(),1);});
await check('next refresh revokes current observed cursor immediately',async()=>{assert.equal((await refresh.begin()).aclEpoch,3);assert.equal(state().status,'pending');assert.equal(state().observedCursor,null);await assert.rejects(refresh.complete(proof({})),/ROOM_EPOCH_CURSOR_CHANGED/);});
await check('pending import cursor advances; new verified membership only',async()=>{raw.exec(`UPDATE "ChatworkRoomImport" SET cursor='c2' WHERE "sourceRoomId"='ROOM1'`);await refresh.complete(proof({aclEpoch:3,observedCursor:'c2',members:[{sourceAccountId:'s2',userAccountId:'u2'}]}));assert.equal(state().observedCursor,'c2');assert.equal(state().status,'ready');assert.equal(count(),2);});
await check('other room untouched',async()=>assert.equal(raw.prepare(`SELECT "aclEpoch" AS epoch FROM "ChatworkRoomImport" WHERE "sourceRoomId"='ROOM2'`).get().epoch,4));
await check('factory maps least-privilege locks internally with a raw transaction factory',async()=>{
 const calls=[];let transaction=0,epoch=1;
 const rawPrisma={$queryRawUnsafe:async sql=>{assert.equal(sql,'SELECT current_database() AS db,current_user AS role');return [{db:'erp4_pilot_acl',role:'erp4_pilot_acl_refresh'}]}};
 const rawFactory=p=>{assert.equal(p,rawPrisma);return {transaction:async fn=>{
   const current=++transaction;
   return fn({query:async(sql,params=[])=>{
    calls.push([current,sql,params]);
    assert.ok(!sql.includes('FOR UPDATE OF b,r')&&!sql.includes('FOR SHARE'));
    if(sql==='SELECT * FROM public.erp4_pilot_lock_room($1)')return {rows:[{sourceRoomId:'ROOM1',roomId:'native1',mode:'mirror',aclEpoch:epoch,cursor:'c1',deletedAt:null,allowExternalUsers:false,allowExternalIntegrations:false}]};
    if(sql.startsWith('UPDATE "ChatworkRoomImport"')){epoch=params[0];return {affectedRows:1}}
    if(sql.startsWith('SELECT "aclEpoch",status'))return {rows:[{aclEpoch:epoch,status:'pending'}]};
    if(sql.startsWith("SELECT timezone"))return {rows:[{now:new Date('2026-12-27T00:00:00.000Z')}]};
    if(sql==='SELECT * FROM public.erp4_pilot_lock_canonical($1,$2)')return {rows:[{id:params[1]}]};
    return {affectedRows:1};
   }});
 }}};
 const instance=await buildRefreshPilot({prisma:rawPrisma,expectedDatabase:'erp4_pilot_acl',expectedRole:'erp4_pilot_acl_refresh',sourceRoomId:'ROOM1',trustedReviewPublicKey:publicKey,createPrismaImportDatabase:rawFactory});
 assert.equal((await instance.begin()).aclEpoch,2);
 assert.equal((await instance.complete(proof({}))).aclEpoch,2);
 assert.equal(transaction,2);
 assert.deepEqual(calls.filter(([,sql])=>sql.startsWith('SELECT * FROM public.erp4_pilot_lock_')).map(([tx,sql,params])=>[tx,sql,params]),[
  [1,'SELECT * FROM public.erp4_pilot_lock_room($1)',['ROOM1']],
  [2,'SELECT * FROM public.erp4_pilot_lock_room($1)',['ROOM1']],
  [2,'SELECT * FROM public.erp4_pilot_lock_canonical($1,$2)',['ROOM1','u1']],
 ]);
});
console.log(n+'/'+n+' PASS: signed fabricated approvals on SQLite + raw factory recording test, not PostgreSQL locks');
raw.close();
}
