import { createHash, randomUUID } from 'node:crypto';
const sha = v => createHash('sha256').update(v).digest('hex');
const safeId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const seconds = v => Number.isSafeInteger(v) && v >= 0 && v <= 4102444800;
const fail = code => { throw new Error(code); };
const one = async (tx, sql, args=[]) => (await tx.query(sql,args)).rows[0] ?? null;
const fieldKeys=['sourceMessageId','sourceAuthorId','sentSeconds','version','parentSourceMessageId','historicalImport','classificationVerified','safeBody','deleted','explicitDeletionEvidence','rawHash','attachmentsVerified','fileIds'];
function normalize(p) {
  if(!p || !safeId(p.sourceMessageId)||!safeId(p.sourceAuthorId) ||
      !seconds(p.sentSeconds)||!seconds(p.version)||p.version<p.sentSeconds||
      (p.parentSourceMessageId!==null && !safeId(p.parentSourceMessageId)) ||
      p.parentSourceMessageId===p.sourceMessageId ||
      typeof p.historicalImport!=='boolean'||p.classificationVerified!==true||
      typeof p.deleted!=='boolean'||typeof p.explicitDeletionEvidence!=='boolean'||
      p.deleted&&!p.explicitDeletionEvidence||(!p.deleted&&(typeof p.safeBody!=='string'||p.safeBody.length>100000||p.safeBody.includes('\0')))||
      p.deleted&&p.safeBody!==null||!hash(p.rawHash)||
      p.attachmentsVerified!==true||!Array.isArray(p.fileIds)||p.fileIds.length!==0)
    fail('UNVERIFIED_OR_UNSUPPORTED_RECORD');
  // Unknown or attachment-bearing observations may be staged upstream, not silently ingested.
  return Object.fromEntries(fieldKeys.map(k=>[k,p[k]]));
}
const requestHash = (input, records) => sha(JSON.stringify({
  room:input.sourceRoomId,batch:input.batchId,prior:input.priorCursor,next:input.nextCursor,
  acl:input.aclEpoch,evidence:input.manifestHash,records,occurrences:input.evidence
}));
const versionHash = p => sha(JSON.stringify({
  author:p.sourceAuthorId,sent:p.sentSeconds,parent:p.parentSourceMessageId,
  version:p.version,historical:p.historicalImport,body:p.safeBody,deleted:p.deleted
}));
export async function importVerifiedBatch(db, input, {afterWrite,beforeCommit}={}) {
  if (!input || !safeId(input.sourceRoomId)||!safeId(input.batchId)||!safeId(input.priorCursor)||
      !safeId(input.nextCursor)||input.priorCursor===input.nextCursor||
      !Number.isSafeInteger(input.aclEpoch)||input.aclEpoch<1||
      !hash(input.manifestHash)||input.manifestVerified!==true||
      input.continuityVerified!==true||input.aclVerified!==true||
      !Array.isArray(input.records)||input.records.length>1000)
      fail('UNVERIFIED_BATCH');
  const records=input.records.map(normalize);
  // Canonical input ordering makes an identical repeated batch independent of viewport order.
  records.sort((a,b)=>a.sourceMessageId<b.sourceMessageId?-1:a.sourceMessageId>b.sourceMessageId?1:0);
  if(new Set(records.map(r=>r.sourceMessageId)).size!==records.length)fail('DUPLICATE_IN_BATCH');
  // Evidence comes from verified archive stage only, not from clients.
  if(!Array.isArray(input.evidence)||!input.evidence.length||input.evidence.length>100000)fail('EVIDENCE_REQUIRED');
  const ids=new Set(records.map(x=>x.sourceMessageId)),seen=new Set(),covered=new Set();
  for(const e of input.evidence){
    if(!e||!ids.has(e.sourceMessageId)||!Number.isInteger(e.sequence)||e.sequence<1||e.sequence>2147483647||!Number.isInteger(e.index)||e.index<0||e.index>2147483647||!hash(e.rawHash)||!hash(e.rawHtmlHash))fail('EVIDENCE_INVALID');
    const pos=e.sequence+':'+e.index;if(seen.has(pos))fail('EVIDENCE_POSITION_DUPLICATE');seen.add(pos);covered.add(e.sourceMessageId);
  }
  if(covered.size!==ids.size)fail('EVIDENCE_COVERAGE');
  const digest=requestHash(input,records);
  return db.transaction(async tx=>{
    const room=await one(tx,'SELECT b.*,r."deletedAt" AS deleted_room FROM "ChatworkRoomImport" b JOIN "ChatRoom" r ON r.id=b."roomId" WHERE b."sourceRoomId"=$1 FOR UPDATE OF b,r',[input.sourceRoomId]);
    if(!room||room.deleted_room!==null||room.mode!=='mirror'||BigInt(room.aclEpoch)!==BigInt(input.aclEpoch))fail('ROOM_OR_ACL_CHANGED');
    const prior=await one(tx,'SELECT * FROM "ChatworkImportBatch" WHERE "sourceRoomId"=$1 AND "batchId"=$2',[input.sourceRoomId,input.batchId]);
    if(prior){
      if(prior.requestHash!==digest)fail('BATCH_ID_CONFLICT');
      return {replayed:true,inserted:0,updated:0,cursor:room.cursor};
    }
    if(room.cursor!==input.priorCursor)fail('CURSOR_CONFLICT');
    let inserted=0,updated=0;const pending=[...records];
    while(pending.length){
      let progress=false;
      for(let i=pending.length-1;i>=0;i--){
        const p=pending[i];
        const raw=await one(tx,'SELECT p.*,m."userId" AS native_user,m."body" AS native_body,m."historicalImport" AS native_history,m."deletedAt" AS native_deleted,EXTRACT(EPOCH FROM m."createdAt")::bigint AS native_sent,EXTRACT(EPOCH FROM m."updatedAt")::bigint AS native_updated FROM "ChatworkPostImport" p JOIN "ChatMessage" m ON m.id=p."messageId" AND m."roomId"=p."roomId" WHERE p."sourceRoomId"=$1 AND p."sourceMessageId"=$2 FOR UPDATE OF p,m',[room.sourceRoomId,p.sourceMessageId]);
        const author=await one(tx,'SELECT "userId" FROM "ChatworkAuthorImport" WHERE "sourceRoomId"=$1 AND "sourceAuthorId"=$2 FOR SHARE',[room.sourceRoomId,p.sourceAuthorId]);
        if(!author)fail('AUTHOR_MAPPING_MISSING');
        if(p.historicalImport!==(BigInt(p.sentSeconds)<=BigInt(room.initialWatermark)))fail('CLASSIFICATION_WATERMARK_CONFLICT');
        const vh=versionHash(p);
        if(raw){
          // Source identity and classification are immutable; no timestamp-based resurrection.
          if(raw.sourceAuthorId!==p.sourceAuthorId||BigInt(raw.sentSeconds)!==BigInt(p.sentSeconds)||
             raw.parentSourceMessageId!==p.parentSourceMessageId||raw.historicalImport!==p.historicalImport)
            fail('IDENTITY_CHANGED');
          const nativeHash=versionHash({
            sourceAuthorId:raw.sourceAuthorId,sentSeconds:Number(raw.sentSeconds),
            parentSourceMessageId:raw.parentSourceMessageId,version:Number(raw.version),
            historicalImport:raw.native_history,safeBody:raw.native_deleted!==null?null:raw.native_body,
            deleted:raw.native_deleted!==null
          });
          if(raw.native_user!==author.userId||raw.native_history!==raw.historicalImport||
             (raw.native_deleted!==null)!==raw.deleted||
             BigInt(raw.native_sent)!==BigInt(raw.sentSeconds)||
             BigInt(raw.native_updated)!==BigInt(raw.version)||
             nativeHash!==raw.versionHash)fail('NATIVE_IDENTITY_MISMATCH');
          if(BigInt(raw.version)>BigInt(p.version))fail('STALE_VERSION_UNPROVEN');
          if(BigInt(raw.version)===BigInt(p.version)){
            if(raw.versionHash!==vh)fail('SAME_VERSION_CONFLICT');
            pending.splice(i,1);progress=true;continue;
          }
          if(raw.deleted&&!p.deleted)fail('TOMBSTONE_RESURRECTION');
          await tx.query(`UPDATE "ChatMessage" SET "body"=$1,"updatedAt"=to_timestamp($2) AT TIME ZONE 'UTC',"deletedAt"=CASE WHEN $3::bigint IS NULL THEN NULL ELSE to_timestamp($3) AT TIME ZONE 'UTC' END,"deletedReason"=$4 WHERE id=$5 AND "roomId"=$6 AND "userId"=$7`,[p.deleted?'':p.safeBody,p.version,p.deleted?p.version:null,p.deleted?'source_deleted':null,raw.messageId,room.roomId,author.userId]).then(r=>{if(r.affectedRows!==1)fail('NATIVE_IDENTITY_MISMATCH')});
          await tx.query('UPDATE "ChatworkPostImport" SET "version"=$1,"versionHash"=$2,"rawHash"=$3,"deleted"=$4 WHERE "sourceRoomId"=$5 AND "sourceMessageId"=$6',[p.version,vh,p.rawHash,p.deleted,room.sourceRoomId,p.sourceMessageId]);
          updated++;
        } else {
          if(p.deleted)fail('UNKNOWN_TOMBSTONE');
          let parent=null,root=null;
          if(p.parentSourceMessageId!==null){
            parent=await one(tx,'SELECT p."messageId",m."threadRootId" FROM "ChatworkPostImport" p JOIN "ChatMessage" m ON m.id=p."messageId" AND m."roomId"=p."roomId" WHERE p."sourceRoomId"=$1 AND p."sourceMessageId"=$2',[room.sourceRoomId,p.parentSourceMessageId]);
            if(!parent)continue;
            root=parent.threadRootId??parent.messageId;
          }
          const target=randomUUID();
          await tx.query(`INSERT INTO "ChatMessage"("id","roomId","parentMessageId","threadRootId","userId","body","createdAt","updatedAt","historicalImport") VALUES($1,$2,$3,$4,$5,$6,to_timestamp($7) AT TIME ZONE 'UTC',to_timestamp($8) AT TIME ZONE 'UTC',$9)`,[target,room.roomId,parent?.messageId??null,root,author.userId,p.safeBody,p.sentSeconds,p.version,p.historicalImport]);
          await tx.query('INSERT INTO "ChatworkPostImport"("sourceRoomId","sourceMessageId","roomId","messageId","sourceAuthorId","sentSeconds","parentSourceMessageId","version","versionHash","rawHash","historicalImport","deleted") VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false)',[room.sourceRoomId,p.sourceMessageId,room.roomId,target,p.sourceAuthorId,p.sentSeconds,p.parentSourceMessageId,p.version,vh,p.rawHash,p.historicalImport]);
          inserted++;
        }
        if(afterWrite) await afterWrite({inserted,updated});
        pending.splice(i,1);progress=true;
      }
      if(!progress)fail('MISSING_OR_CYCLIC_PARENT');
    }
    await tx.query('INSERT INTO "ChatworkImportBatch"("sourceRoomId","batchId","requestHash","priorCursor","nextCursor","manifestHash") VALUES($1,$2,$3,$4,$5,$6)',[room.sourceRoomId,input.batchId,digest,input.priorCursor,input.nextCursor,input.manifestHash]);
    for(const e of input.evidence){
      await tx.query('INSERT INTO "ChatworkImportEvidence"("sourceRoomId","batchId","sequence","recordIndex","sourceMessageId","rawHash","rawHtmlHash") VALUES($1,$2,$3,$4,$5,$6,$7)',[room.sourceRoomId,input.batchId,e.sequence,e.index,e.sourceMessageId,e.rawHash,e.rawHtmlHash]);
    }
    const updatedCursor=await tx.query('UPDATE "ChatworkRoomImport" SET cursor=$1 WHERE "sourceRoomId"=$2 AND cursor=$3 AND "aclEpoch"=$4 AND mode=\'mirror\'',[input.nextCursor,room.sourceRoomId,input.priorCursor,input.aclEpoch]);
    if(updatedCursor.affectedRows!==1)fail('CURSOR_WRITE_CONFLICT');
    if(beforeCommit) await beforeCommit();
    return {replayed:false,inserted,updated,cursor:input.nextCursor};
  });
}
