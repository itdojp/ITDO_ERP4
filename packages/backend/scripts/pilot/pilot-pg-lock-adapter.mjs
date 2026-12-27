// Proposed lock-only adapter. Existing factory retains the same Serializable tx.
// Not wired into normal ERP4 and not enabled until an owner decision/real PG tests.
const refreshRoom='SELECT b."sourceRoomId",b."roomId",b.mode,b."aclEpoch",b.cursor,r."deletedAt",r."allowExternalUsers",r."allowExternalIntegrations" FROM "ChatworkRoomImport" b JOIN "ChatRoom" r ON r.id=b."roomId" WHERE b."sourceRoomId"=$1 FOR UPDATE OF b,r';
const importRoom='SELECT b.*,r."deletedAt" AS deleted_room FROM "ChatworkRoomImport" b JOIN "ChatRoom" r ON r.id=b."roomId" WHERE b."sourceRoomId"=$1 FOR UPDATE OF b,r';
const refreshCanonical='SELECT id FROM "UserAccount" WHERE id=$1 AND active=TRUE AND "deletedAt" IS NULL FOR SHARE';
const importAuthor='SELECT "userId" FROM "ChatworkAuthorImport" WHERE "sourceRoomId"=$1 AND "sourceAuthorId"=$2 FOR SHARE';
export function fixedPilotLockAdapter({prisma,createPrismaImportDatabase,sourceRoomId,role}) {
  if(!/^[A-Za-z0-9_-]{1,160}$/.test(sourceRoomId)||!['refresh','import'].includes(role)) throw Error('INVALID_PILOT_LOCK_SCOPE');
  const db=createPrismaImportDatabase(prisma);
  const requireRoom=args=>{if(args[0]!==sourceRoomId) throw Error('WRONG_PILOT_LOCK_SCOPE');};
  return {transaction:fn=>db.transaction(tx=>fn({
    async query(sql,args=[]) {
      if(sql===(role==='refresh'?refreshRoom:importRoom)) {
        requireRoom(args);
        return tx.query('SELECT * FROM public.erp4_pilot_lock_room($1)',args);
      }
      if(role==='refresh'&&sql===refreshCanonical) {
        if(args.length!==1)throw Error('WRONG_PILOT_LOCK_ARGS');
        return tx.query('SELECT * FROM public.erp4_pilot_lock_canonical($1,$2)',[sourceRoomId,args[0]]);
      }
      if(role==='import'&&sql===importAuthor) {
        requireRoom(args);
        return tx.query('SELECT * FROM public.erp4_pilot_lock_author($1,$2)',args);
      }
      // If an upstream fixed room/account/author lock changes, the runtime roles
      // have no UPDATE right on ChatRoom, UserAccount or author mapping: it fails closed.
      return tx.query(sql,args);
    }
  }))};
}
