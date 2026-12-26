import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyArchive, importArchive } from './lib/verify-archive-v3.mjs';
import { importVerifiedBatch } from './lib/importer-v3.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const roomId = 'synthetic-native-import-room';
const sourceRoomId = '90001';
const authorId = 'synthetic-native-import-author';
const viewerId = 'synthetic-native-import-viewer';
const outsiderId = 'synthetic-native-import-outsider';
const marker = 'synthetic-native-import-marker';
const runId = 'e04a48fd-b38a-4672-8bda-06cf5cc45b58';
const sent = 1767225600; // 2026-01-01T00:00:00Z
const watermark = sent + 3600;
const postTime = new Date(sent * 1000).toISOString();
const start = '2026-01-01T01:01:00.000Z';
const observed = '2026-01-01T01:02:00.000Z';
const end = '2026-01-01T01:03:00.000Z';
const serial = (v) => JSON.parse(JSON.stringify(v, (_, n) => typeof n === 'bigint' ? n.toString() : n));

// Deliberately fabricated archive bytes that mirror the reviewed #11 output.
// Key exists only inside the test; no source/account/real credentials used.
export function makeSyntheticArchive() {
  const base = { schema_version:'0.1.0',run_id:runId,room_id:sourceRoomId };
  const rawHtml = '<span>'+marker+'</span>';
  const attr = (selectorKey,attribute) => ({ selectorKey,attribute,kind:'dom_attribute' });
  const msg = { messageId:'501',authorAccountId:'8001',sentAtUnixSeconds:sent,
    sourceQuality:'browser_only',unresolvedReasons:[],extractionIssues:[],
    evidence:{ messageId:attr('message_id','data-mid'),authorAccountId:attr('account_id','data-account'),
      sentAt:attr('sent_at','datetime'),fileIds:null,body:{selectorKey:'body'} },
    rawHtml,visibleBody:marker,edited:false,deleted:false,updatedAtUnixSeconds:null,fileIds:[],
    sentAtCapture:{raw:'2026-01-01T00:00:00Z',format:'iso_8601',precision:'second'},
    fileIdScan:{configured:true,selectorKey:'file_id',attribute:'data-file',matchedCount:0,invalidCount:0} };
  const obj = {
    'run-start.json':{ ...base,started_at:start,source:'chatwork_browser_ui',adapter_id:'synthetic-adapter',
      selector_profile_id:'synthetic-v1',api_baseline_count:0 },
    '000001-viewport.json':{ ...base,sequence:1,observation:{ roomId:sourceRoomId,adapterId:'synthetic-adapter',
      selectorProfileId:'synthetic-v1',sessionState:'authenticated',pageUrlRedacted:'https://www.chatwork.com/',
      observedAt:observed,beginningState:'reached', messages:[msg],
      diagnostics:{messageElementCount:1,missingSelectorKeys:[],ambiguousSelectorKeys:[]} } },
    'run-complete.json':{ ...base,completed_at:end,outcome:'completed',
      summary:{schemaVersion:'0.1.0',runId,roomId:sourceRoomId,startedAt:start,completedAt:end,
        reachedBeginning:true,viewportCount:1,uniqueAuthoritativeMessageCount:1,unresolvedCandidateCount:0,
        oldestSentAtUnixSeconds:sent,oldestMessageId:'501',apiOverlap:{baselineCount:0}} }
  };
  const files = new Map(Object.entries(obj).map(([n,v])=>[n,Buffer.from(JSON.stringify(v))]));
  const manifest = {schema:'erp4-archive-attestation-v1',runId,sourceRoomId,collectorAccountId:'90002',
    adapterId:'synthetic-adapter',profileId:'synthetic-v1',aclEpoch:1,initialWatermark:watermark,
    coverage:'initial-complete',priorCursor:'c0',nextCursor:'c1',
    files:[...files].map(([name,b])=>({name,bytes:b.length,sha256:sha(b)})),
    records:[{sequence:1,index:0,messageId:'501',authorAccountId:'8001',sentSeconds:sent,
      rawHtmlHash:sha(Buffer.from(rawHtml)),safeBodyHash:sha(Buffer.from(marker)),authorMapped:true,
      timePrecision:'explicit-utc-second',inventory:'no-files-tasks-replies',
      inventoryReviewScope:'direct-and-referenced-files-tasks-replies'}]};
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  return { archive:{files,manifestBytes,signature:sign(null,manifestBytes,privateKey)},
    trusted:{publicKey,sourceRoomId,collectorAccountId:'90002',adapterId:'synthetic-adapter',
      profileId:'synthetic-v1',aclEpoch:1,initialWatermark:watermark,initialCursor:'c0',
      expectedRoomUrl:'https://www.chatwork.com/',nowMs:Date.parse(end),
      selectors:{messageId:'message_id',author:'account_id',sentAt:'sent_at',body:'body',fileAttribute:'data-file'}} };
}

// Only callable by the existing isolated pilot, after its full GitHub-hosted,
// random-password, disposable PostgreSQL, storage and server identity preflight.
export async function checkNativeImport({phase,prisma,app,root}) {
  assert.ok(phase==='primary'||phase==='restore');
  assert.equal(process.env.CHATWORK_SYNTHETIC_ROOM_CONFIRM,'1');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REF,'refs/heads/dot/synthetic-one-room-20261218');
  const identity=await prisma.$queryRaw`SELECT current_database() AS db,current_user AS role`;
  assert.equal(identity[0].db,'erp4_synthetic_room_'+phase);
  assert.equal(identity[0].role,'erp4_synthetic_room');
  const {createPrismaImportDatabase}=await import('../dist/adapters/chat/prismaImportTransaction.js');
  const db=createPrismaImportDatabase(prisma);
  const {archive,trusted}=makeSyntheticArchive(), verified=verifyArchive(archive,trusted);
  const snapshotPath=path.join(root,'native-import.synthetic.json');
  const req=(method,url,actor,payload)=>app.inject({method,url,headers:{'x-user-id':actor,'x-roles':'user'},payload});
  const json=(response,expected=200)=>{assert.equal(response.statusCode,expected);return response.json()};
  const unread=async()=>json(await req('GET','/chat-rooms/'+roomId+'/unread',viewerId)).unreadCount;
  const countNotices=()=>prisma.appNotification.count();
  const snapshot=async()=>serial({
    room:await prisma.chatworkRoomImport.findUnique({where:{sourceRoomId}}),
    posts:await prisma.chatworkPostImport.findMany({where:{sourceRoomId},orderBy:{sourceMessageId:'asc'}}),
    batches:await prisma.chatworkImportBatch.findMany({where:{sourceRoomId},orderBy:{batchId:'asc'}}),
    evidence:await prisma.chatworkImportEvidence.findMany({where:{sourceRoomId},orderBy:[{sequence:'asc'},{recordIndex:'asc'}]}),
    messages:await prisma.chatMessage.findMany({where:{roomId},orderBy:{id:'asc'},
      select:{id:true,body:true,roomId:true,userId:true,createdAt:true,updatedAt:true,historicalImport:true,activitySequence:true}}),
    state:await prisma.chatReadState.findUnique({where:{roomId_userId:{roomId,userId:viewerId}}})
  });
  const beforeNotices=await countNotices();
  async function visibility(id){
    const stateBefore=(await snapshot()).state;
    const result=json(await req('GET','/chat-rooms/'+roomId+'/messages?limit=20',viewerId));
    const record=result.items.find(x=>x.id===id);
    assert.equal(Object.hasOwn(record??{},'historicalImport'),false);
    assert.equal(record?.body,marker);
    const thread=json(await req('GET','/chat-messages/'+id+'/thread?limit=20',viewerId));
    assert.equal(thread.root.id,id);assert.equal(Object.hasOwn(thread.root,'historicalImport'),false);
    const eligibility=json(await req('POST','/chat-rooms/'+roomId+'/read-boundary-eligibility',viewerId,
      {messageIds:[id,'synthetic-native-read','synthetic-native-unread']}));
    assert.deepEqual(eligibility.items,[{messageId:id,readBoundaryEligible:false},
      {messageId:'synthetic-native-read',readBoundaryEligible:true},
      {messageId:'synthetic-native-unread',readBoundaryEligible:true}]);
    const noAccess=await req('POST','/chat-rooms/'+roomId+'/read-boundary-eligibility',outsiderId,{messageIds:[id]});
    assert.equal(noAccess.statusCode,404);
    const incomplete=await req('POST','/chat-rooms/'+roomId+'/read-boundary-eligibility',viewerId,
      {messageIds:[id,'synthetic-missing']});
    assert.equal(incomplete.statusCode,404);
    const searchUrl='/chat-messages/search?q='+marker+'&limit=20';
    const search=json(await req('GET',searchUrl,viewerId));
    assert.deepEqual(search.items.map(x=>x.id),[id]);
    assert.equal(json(await req('GET',searchUrl,outsiderId)).items.length,0);
    assert.ok([403,404].includes((await req('GET','/chat-rooms/'+roomId+'/messages?limit=20',outsiderId)).statusCode));
    assert.equal((await req('GET','/chat-messages/'+id+'/thread?limit=20',outsiderId)).statusCode,404);
    const rejected=json(await req('POST','/chat-rooms/'+roomId+'/read',viewerId,
      {through:postTime,throughMessageId:id}),400);
    assert.equal(rejected.error.code,'INVALID_READ_BOUNDARY');
    assert.deepEqual((await snapshot()).state,stateBefore);
    assert.equal(await unread(),1);
    assert.equal(await countNotices(),beforeNotices);
  }
  if(phase==='primary'){
    await prisma.userAccount.createMany({data:[authorId,viewerId,outsiderId].map(id=>({id,userName:id,active:true}))});
    await prisma.chatRoom.create({data:{id:roomId,type:'private_group',name:'Synthetic native import',isOfficial:false}});
    await prisma.chatRoomMember.createMany({data:[authorId,viewerId].map(userId=>({roomId,userId}))});
    await prisma.chatworkRoomImport.create({data:{sourceRoomId,roomId,mode:'mirror',aclEpoch:1n,cursor:'c0',initialWatermark:BigInt(watermark)}});
    await prisma.chatworkAuthorImport.create({data:{sourceRoomId,sourceAuthorId:'8001',userId:authorId}});
    // Direct fixture rows model a read and an unread arrival; not a mirror posting API.
    const old=await prisma.chatMessage.create({data:{id:'synthetic-native-read',roomId,userId:authorId,body:'read ordinary',
      createdAt:new Date((sent+3601)*1000)}});
    assert.equal(old.historicalImport,false);
    json(await req('POST','/chat-rooms/'+roomId+'/read',viewerId,{through:old.createdAt.toISOString(),throughMessageId:old.id}));
    await prisma.chatMessage.create({data:{id:'synthetic-native-unread',roomId,userId:authorId,body:'unread ordinary',
      createdAt:new Date((sent+3602)*1000)}});
    assert.equal(await unread(),1);
    const before=await snapshot();
    // Exercise actual transaction rollback after durable native + evidence writes.
    await assert.rejects(()=>importVerifiedBatch(db,{...verified.input,evidence:verified.evidence},
      {beforeCommit:()=>{throw new Error('synthetic-abort-before-commit')}}),/synthetic-abort-before-commit/);
    assert.deepEqual(await snapshot(),before);
    assert.equal(await unread(),1);
    assert.deepEqual(await importArchive(db,archive,trusted),{replayed:false,inserted:1,updated:0,cursor:'c1',evidence:verified.evidence});
    const after=await snapshot();
    assert.equal(after.posts.length,1);assert.equal(after.batches.length,1);assert.equal(after.evidence.length,1);
    assert.equal(after.batches[0].manifestHash,sha(archive.manifestBytes));
    assert.equal(after.evidence[0].rawHash,verified.evidence[0].rawHash);
    assert.equal(after.state.lastReadMessageId,old.id);
    assert.equal(after.room.cursor,'c1');
    const id=after.posts[0].messageId;
    assert.equal(after.messages.find(x=>x.id===id)?.createdAt,postTime);
    assert.equal((await importArchive(db,archive,trusted)).replayed,true);
    assert.deepEqual(await snapshot(),after);
    await visibility(id);
    await writeFile(snapshotPath,JSON.stringify(after),{flag:'wx'});
    console.log('NATIVE_IMPORT_PRIMARY_PASS: signed synthetic archive, transaction rollback, import, replay, historical unread / actual API');
  } else {
    const previous=JSON.parse(await readFile(snapshotPath,'utf8'));
    assert.deepEqual(await snapshot(),previous);
    assert.equal((await importArchive(db,archive,trusted)).replayed,true);
    assert.deepEqual(await snapshot(),previous);
    await visibility(previous.posts[0].messageId);
    console.log('NATIVE_IMPORT_RESTORE_PASS: database restore, identical source evidence and native links, replay / actual API');
  }
}
