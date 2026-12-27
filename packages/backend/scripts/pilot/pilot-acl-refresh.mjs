import {createHash,verify} from 'node:crypto';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(v);
const fail=code=>{throw Error(code)};
const one=async(tx,sql,args)=>(await tx.query(sql,args)).rows[0]??null;
const changed=(r,code)=>{if(r.affectedRows!==1)fail(code)};
const lockRoom=async(tx,room)=>one(tx,`SELECT b."sourceRoomId",b."roomId",b.mode,b."aclEpoch",b.cursor,r."deletedAt",r."allowExternalUsers",r."allowExternalIntegrations" FROM "ChatworkRoomImport" b JOIN "ChatRoom" r ON r.id=b."roomId" WHERE b."sourceRoomId"=$1 FOR UPDATE OF b,r`,[room]);
function validRoom(r){return r&&r.mode==='mirror'&&r.deletedAt===null&&r.allowExternalUsers===false&&r.allowExternalIntegrations===false;}
function epochNumber(value){const n=Number(value);if(!Number.isSafeInteger(n)||n<1)fail('INVALID_EPOCH');return n;}
export function createAclRefresh({db,sourceRoomId,trustedReviewPublicKey}){
  if(!id(sourceRoomId)||!db||typeof db.transaction!=='function'||trustedReviewPublicKey?.asymmetricKeyType!=='ed25519')fail('INVALID_CONFIG');
  return {
    async begin(){
      return db.transaction(async tx=>{
        const b=await lockRoom(tx,sourceRoomId);
        if(!validRoom(b))fail('ROOM_NOT_ELIGIBLE');
        const old=epochNumber(b.aclEpoch);
        const next=epochNumber(old+1);
        changed(await tx.query('UPDATE "ChatworkRoomImport" SET "aclEpoch"=$1 WHERE "sourceRoomId"=$2 AND "aclEpoch"=$3 AND mode=\'mirror\'',[next,sourceRoomId,old]),'EPOCH_CHANGED');
        changed(await tx.query(`INSERT INTO "ChatworkPilotAclState"("sourceRoomId","aclEpoch",status) VALUES($1,$2,'pending') ON CONFLICT ("sourceRoomId") DO UPDATE SET "aclEpoch"=EXCLUDED."aclEpoch",status='pending',"observedCursor"=NULL,"observedAt"=NULL,"expiresAt"=NULL,"proofHash"=NULL`,[sourceRoomId,next]),'FREEZE_FAILED');
        return {sourceRoomId,aclEpoch:next,priorCursor:b.cursor};
      });
    },
    async complete({proofBytes,signature}){
      // Independent authorized reviewer signs exact membership/mapping plus completed content diff.
      // This only validates provenance and consistency, not truth/completeness of the source UI.
      if(!Buffer.isBuffer(proofBytes)||proofBytes.length>1_000_000||!Buffer.isBuffer(signature)||!verify(null,proofBytes,trustedReviewPublicKey,signature))fail('UNVERIFIED_PROOF');
      let p;try{p=JSON.parse(proofBytes.toString('utf8'));}catch{fail('INVALID_PROOF');}
      if(!p||p.schema!=='erp4-pilot-acl-review-v1'||p.sourceRoomId!==sourceRoomId||
         !Number.isSafeInteger(p.aclEpoch)||p.aclEpoch<1||!id(p.observedCursor)||
         p.membershipComplete!==true||p.contentDiffReviewed!==true||
         typeof p.membershipEvidenceHash!=='string'||typeof p.contentDiffEvidenceHash!=='string'||
         !/^[a-f0-9]{64}$/.test(p.membershipEvidenceHash)||!/^[a-f0-9]{64}$/.test(p.contentDiffEvidenceHash)||!Array.isArray(p.members)||p.members.length<1||p.members.length>10000||
         typeof p.observedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(p.observedAt))fail('INVALID_PROOF');
      const seenSource=new Set(),seenUser=new Set();
      for(const m of p.members){
        if(!m||!id(m.sourceAccountId)||!id(m.userAccountId)||seenSource.has(m.sourceAccountId)||seenUser.has(m.userAccountId))fail('AMBIGUOUS_MEMBER');
        seenSource.add(m.sourceAccountId);seenUser.add(m.userAccountId);
      }
      const observed=new Date(p.observedAt);if(!Number.isFinite(observed.getTime())||observed.toISOString()!==p.observedAt)fail('INVALID_TIME');
      const expires=new Date(observed.getTime()+15*60*1000);
      const proofHash=createHash('sha256').update(proofBytes).digest('hex');
      return db.transaction(async tx=>{
        const b=await lockRoom(tx,sourceRoomId);
        if(!validRoom(b)||epochNumber(b.aclEpoch)!==p.aclEpoch||b.cursor!==p.observedCursor)fail('ROOM_EPOCH_CURSOR_CHANGED');
        const state=await one(tx,'SELECT "aclEpoch",status FROM "ChatworkPilotAclState" WHERE "sourceRoomId"=$1 FOR UPDATE',[sourceRoomId]);
        if(!state||state.status!=='pending'||epochNumber(state.aclEpoch)!==p.aclEpoch)fail('NOT_PENDING');
        const now=await one(tx,`SELECT timezone('UTC',statement_timestamp()) AS now`,[]);
        // Driver Date is UTC by Prisma contract; SQL UPDATE rechecks database clock.
        if(!(now?.now instanceof Date)||observed>now.now||expires<=now.now)fail('PROOF_NOT_CURRENT');
        for(const m of p.members){
          const canonical=await one(tx,'SELECT id FROM "UserAccount" WHERE id=$1 AND active=TRUE AND "deletedAt" IS NULL FOR SHARE',[m.userAccountId]);
          if(!canonical||canonical.id!==m.userAccountId)fail('CANONICAL_ACCOUNT_INVALID');
          changed(await tx.query('INSERT INTO "ChatworkPilotAclMember"("sourceRoomId","aclEpoch","sourceAccountId","userAccountId") VALUES($1,$2,$3,$4)',[sourceRoomId,p.aclEpoch,m.sourceAccountId,m.userAccountId]),'MEMBER_INSERT_FAILED');
        }
        changed(await tx.query(`UPDATE "ChatworkPilotAclState" SET status='ready',"observedCursor"=$1,"observedAt"=$2,"expiresAt"=$3,"proofHash"=$4 WHERE "sourceRoomId"=$5 AND "aclEpoch"=$6 AND status='pending' AND $2<=timezone('UTC',statement_timestamp()) AND $3>timezone('UTC',statement_timestamp())`,[p.observedCursor,observed,expires,proofHash,sourceRoomId,p.aclEpoch]),'READY_CONFLICT_OR_EXPIRED');
        return {sourceRoomId,aclEpoch:p.aclEpoch,observedCursor:p.observedCursor};
      });
    }
  };
}
