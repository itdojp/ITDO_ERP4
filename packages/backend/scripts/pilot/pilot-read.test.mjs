import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPilotReadServer,readSQL} from './pilot-read-server.mjs';
// The application's baseline Node20 does not provide node:sqlite. Only this
// extra fixture is explicitly skipped there; a dedicated Node24 CI job runs it.
if (process.versions.node.split('.')[0]==='20' && process.env.ERP4_PILOT_REQUIRE_SQLITE!=='1') {
  test('required Node24 pilot fixture', {skip:'node:sqlite unavailable in Node20; dedicated Node24 job is required'}, ()=>{});
} else {
const {DatabaseSync}=await import('node:sqlite');
const db=new DatabaseSync(':memory:');
let now='2026-12-27T00:00:00.000Z';
db.function('statement_timestamp',()=>now);
db.function('timezone',(_zone,stamp)=>stamp);
db.function('strpos',(s,q)=>s.indexOf(q)+1);
db.exec(`
CREATE TABLE "ChatworkRoomImport"("sourceRoomId" TEXT PRIMARY KEY,"roomId" TEXT,mode TEXT,"aclEpoch" INTEGER,cursor TEXT);
CREATE TABLE "ChatRoom"(id TEXT PRIMARY KEY,"deletedAt" TEXT,"allowExternalUsers" INTEGER,"allowExternalIntegrations" INTEGER);
CREATE TABLE "ChatworkPilotAclState"("sourceRoomId" TEXT PRIMARY KEY,"aclEpoch" INTEGER,status TEXT,"observedCursor" TEXT,"observedAt" TEXT,"expiresAt" TEXT);
CREATE TABLE "AuthSession"("sessionTokenHash" TEXT PRIMARY KEY,"revokedAt" TEXT,"expiresAt" TEXT,"idleExpiresAt" TEXT,"providerType" TEXT,"userAccountId" TEXT,"userIdentityId" TEXT,issuer TEXT,"providerSubject" TEXT);
CREATE TABLE "UserAccount"(id TEXT PRIMARY KEY,active INTEGER,"deletedAt" TEXT);
CREATE TABLE "UserIdentity"(id TEXT PRIMARY KEY,"userAccountId" TEXT,"providerType" TEXT,issuer TEXT,"providerSubject" TEXT,status TEXT,"effectiveUntil" TEXT);
CREATE TABLE "ChatworkPilotAclMember"("sourceRoomId" TEXT,"aclEpoch" INTEGER,"sourceAccountId" TEXT,"userAccountId" TEXT);
CREATE TABLE "ChatRoomMember"("roomId" TEXT,"userId" TEXT,"deletedAt" TEXT);
CREATE TABLE "ChatworkPostImport"("sourceRoomId" TEXT,"roomId" TEXT,"sourceMessageId" TEXT,"sourceAuthorId" TEXT,"sentSeconds" INTEGER,"parentSourceMessageId" TEXT,"messageId" TEXT,deleted INTEGER,"historicalImport" INTEGER);
CREATE TABLE "ChatMessage"(id TEXT,"roomId" TEXT,"userId" TEXT,body TEXT,"deletedAt" TEXT,"historicalImport" INTEGER,"messageType" TEXT);
CREATE TABLE "ChatworkAuthorImport"("sourceRoomId" TEXT,"sourceAuthorId" TEXT,"userId" TEXT);
CREATE TABLE "ChatAttachment"("messageId" TEXT);
INSERT INTO "ChatworkRoomImport" VALUES('ROOM1','native1','mirror',2,'c2'),('ROOM2','native2','mirror',3,'c3');
INSERT INTO "ChatRoom" VALUES('native1',NULL,0,0),('native2',NULL,0,0),('ordinary',NULL,0,0);
INSERT INTO "ChatworkPilotAclState" VALUES('ROOM1',2,'ready','c2','2026-12-26T23:55:00.000Z','2026-12-27T00:10:00.000Z'),('ROOM2',3,'ready','c3','2026-12-26T23:55:00.000Z','2026-12-27T00:10:00.000Z');
INSERT INTO "UserAccount" VALUES('u1',1,NULL),('u2',1,NULL),('author',1,NULL);
INSERT INTO "UserIdentity" VALUES('i1','u1','google_oidc','issuer','sub1','active',NULL),('i2','u2','google_oidc','issuer','sub2','active',NULL);
INSERT INTO "ChatworkPilotAclMember" VALUES('ROOM1',2,'src1','u1'),('ROOM2',3,'src2','u2');
INSERT INTO "ChatRoomMember" VALUES('native1','u1',NULL),('native1','u2',NULL),('native2','u2',NULL);
INSERT INTO "ChatworkPostImport" VALUES('ROOM1','native1','m1','srcAuthor',100,NULL,'native-m1',0,1),('ROOM1','native1','m2','srcAuthor',101,'m1','native-m2',0,1),('ROOM1','native1','dead','srcAuthor',102,NULL,'native-dead',1,1),('ROOM1','native1','attached','srcAuthor',103,NULL,'native-attachment',0,1),('ROOM2','native2','other','srcAuthor',100,NULL,'native-other',0,1);
INSERT INTO "ChatMessage" VALUES('native-m1','native1','author','first query',NULL,1,'text'),('native-m2','native1','author','second query',NULL,1,'text'),('native-dead','native1','author','dead query',NULL,1,'text'),('native-attachment','native1','author','attached query',NULL,1,'text'),('native-other','native2','author','other query',NULL,1,'text'),('native-ordinary','native1','author','native query',NULL,0,'text');
INSERT INTO "ChatworkAuthorImport" VALUES('ROOM1','srcAuthor','author'),('ROOM2','srcAuthor','author');
INSERT INTO "ChatAttachment" VALUES('native-attachment');
`);
const token='AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQq1234567890123';
const outsider='012345678901234567890123456789012345678901234';
const digest=t=>createHash('sha256').update(t).digest('hex');
const ins=db.prepare('INSERT INTO "AuthSession" VALUES (?,NULL,?,?,\'google_oidc\',?,?,\'issuer\',?)');
ins.run(digest(token),'2026-12-27T01:00:00.000Z','2026-12-27T00:30:00.000Z','u1','i1','sub1');
ins.run(digest(outsider),'2026-12-27T01:00:00.000Z','2026-12-27T00:30:00.000Z','u2','i2','sub2');
const statement=db.prepare(readSQL);
let queries=0;
const server=createPilotReadServer({sourceRoomId:'ROOM1',query:async(sql,params)=>{
  assert.equal(sql,readSQL);queries++;return {rows:statement.all(Object.fromEntries(params.map((v,i)=>['$'+(i+1),v])))};
}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
const base='http://127.0.0.1:'+server.address().port;
async function get(path,expected=200,cookie=token,method='GET'){
 const headers={};if(cookie)headers.cookie='erp4_session='+cookie;
 headers['x-user-id']='u1'; // untrusted header must not grant canonical session
 const r=await fetch(base+path,{method,headers});assert.equal(r.status,expected,path);
 assert.equal(r.headers.get('cache-control'),'no-store');return r.json();
}
let pass=0;
async function check(name,fn){await fn();pass++;console.log(name+': PASS');}
const prefix='/pilot/rooms/ROOM1';
try{
 await check('listing only imported text/current source',async()=>assert.deepEqual((await get(prefix+'/messages')).items.map(i=>i.sourceMessageId),['m1','m2']));
 await check('search only within gated room',async()=>assert.deepEqual((await get(prefix+'/search?q=QUERY')).items.map(i=>i.sourceMessageId),['m1','m2']));
 await check('detail parent and stable permalink',async()=>{const r=await get(prefix+'/messages/m2');assert.equal(r.parentSourceMessageId,'m1');assert.equal(r.permalink,prefix+'/messages/m2');});
 await check('keyset pagination',async()=>{const a=await get(prefix+'/messages?limit=1');assert.equal(a.next.afterId,'m1');assert.deepEqual((await get(prefix+'/messages?afterSent='+a.next.afterSent+'&afterId='+a.next.afterId)).items.map(i=>i.sourceMessageId),['m2']);});
 await check('authorized empty differs from denied',async()=>assert.deepEqual((await get(prefix+'/search?q=unmatched')).items,[]));
 await check('matched false import flags are excluded in list/search/detail',async()=>{
  db.exec(`INSERT INTO "ChatworkPostImport" VALUES('ROOM1','native1','not-historical','srcAuthor',104,NULL,'native-not-historical',0,0);
    INSERT INTO "ChatMessage" VALUES('native-not-historical','native1','author','not historical marker',NULL,0,'text');`);
  try {
   assert.deepEqual((await get(prefix+'/messages')).items.map(i=>i.sourceMessageId),['m1','m2']);
   assert.deepEqual((await get(prefix+'/search?q=not%20historical%20marker')).items,[]);
   await get(prefix+'/messages/not-historical',404);
  } finally {
   db.exec(`DELETE FROM "ChatworkPostImport" WHERE "sourceMessageId"='not-historical';
      DELETE FROM "ChatMessage" WHERE id='native-not-historical';`);
  }
 });
 await check('deleted/attachment/ordinary excluded',async()=>{for(const m of ['dead','attached','native-ordinary'])await get(prefix+'/messages/'+m,404);});
 await check('outside room and missing source member',async()=>{await get('/pilot/rooms/ROOM2/messages',404,outsider);await get(prefix+'/messages',404,outsider);});
 await check('untrusted header and no session rejected',async()=>{const n=queries;await get(prefix+'/messages',404,'');assert.equal(queries,n);});
 await check('duplicate session cookie rejected',async()=>{await get(prefix+'/messages',404,token+'; erp4_session='+outsider);});
 await check('no generic endpoint/POST/notification/attachment/knowledge route',async()=>{const n=queries;for(const p of ['/chat-rooms/native1/messages','/notifications','/attachments/any','/knowledge','/healthz'])await get(p,404);await get(prefix+'/messages',404,token,'POST');assert.equal(queries,n);});
 await check('parameterized query and input validation',async()=>{assert.deepEqual((await get(prefix+'/search?q='+encodeURIComponent("' OR 1=1 --"))).items,[]);await get(prefix+'/messages?limit=99',404);await get(prefix+'/search?q=a&q=b',404);await get(prefix+'/messages?afterSent=1',404);});
 async function deny(name,change,undo){await check(name,async()=>{db.exec(change);try{await get(prefix+'/messages',404);await get(prefix+'/search?q=query',404);await get(prefix+'/messages/m1',404);}finally{db.exec(undo);}});}
 await deny('duplicate mapping fail closed',`INSERT INTO "ChatworkPilotAclMember" VALUES('ROOM1',2,'duplicate','u1')`,`DELETE FROM "ChatworkPilotAclMember" WHERE "sourceAccountId"='duplicate'`);
 await deny('pending freeze all read paths',`UPDATE "ChatworkPilotAclState" SET status='pending' WHERE "sourceRoomId"='ROOM1'`,`UPDATE "ChatworkPilotAclState" SET status='ready' WHERE "sourceRoomId"='ROOM1'`);
 await deny('stale epoch',`UPDATE "ChatworkRoomImport" SET "aclEpoch"=3 WHERE "sourceRoomId"='ROOM1'`,`UPDATE "ChatworkRoomImport" SET "aclEpoch"=2 WHERE "sourceRoomId"='ROOM1'`);
 await deny('cursor changed',`UPDATE "ChatworkRoomImport" SET cursor='c3' WHERE "sourceRoomId"='ROOM1'`,`UPDATE "ChatworkRoomImport" SET cursor='c2' WHERE "sourceRoomId"='ROOM1'`);
 await deny('direct ERP member removed',`UPDATE "ChatRoomMember" SET "deletedAt"='x' WHERE "userId"='u1'`,`UPDATE "ChatRoomMember" SET "deletedAt"=NULL WHERE "userId"='u1'`);
 await deny('canonical account inactive',`UPDATE "UserAccount" SET active=0 WHERE id='u1'`,`UPDATE "UserAccount" SET active=1 WHERE id='u1'`);
 await deny('identity revoked',`UPDATE "UserIdentity" SET status='inactive' WHERE id='i1'`,`UPDATE "UserIdentity" SET status='active' WHERE id='i1'`);
 await deny('issuer mismatch',`UPDATE "UserIdentity" SET issuer='other' WHERE id='i1'`,`UPDATE "UserIdentity" SET issuer='issuer' WHERE id='i1'`);
 await deny('session revoked',`UPDATE "AuthSession" SET "revokedAt"='x' WHERE "userAccountId"='u1'`,`UPDATE "AuthSession" SET "revokedAt"=NULL WHERE "userAccountId"='u1'`);
 await deny('external users enabled',`UPDATE "ChatRoom" SET "allowExternalUsers"=1 WHERE id='native1'`,`UPDATE "ChatRoom" SET "allowExternalUsers"=0 WHERE id='native1'`);
 await deny('non-mirror/cutover denied',`UPDATE "ChatworkRoomImport" SET mode='cutover' WHERE "sourceRoomId"='ROOM1'`,`UPDATE "ChatworkRoomImport" SET mode='mirror' WHERE "sourceRoomId"='ROOM1'`);
 await check('expiry exact boundary',async()=>{now='2026-12-27T00:10:00.000Z';await get(prefix+'/messages',404);now='2026-12-27T00:00:00.000Z';});
 await check('postconditions still available',async()=>assert.equal((await get(prefix+'/messages')).items.length,2));
 console.log(pass+'/'+pass+' PASS: actual HTTP + SQLite engine, unchanged read SQL with custom clock/string functions; PostgreSQL not tested');
}finally{server.close();db.close();}
}
