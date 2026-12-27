import {createPilotReadServer,readSQL} from './pilot-read-server.mjs';
import {createAclRefresh} from './pilot-acl-refresh.mjs';
import {fixedPilotLockAdapter} from './pilot-pg-lock-adapter.mjs';
// These factories are opt-in only: no registration in the normal ERP server.
// Use separate clients and least-privilege PostgreSQL roles, never prod.
async function assertIsolated(prisma,expectedDatabase,expectedRole,roleSuffix) {
  if(!/^erp4_pilot_[a-z0-9_]+$/.test(expectedDatabase)||
     !new RegExp('^erp4_pilot_[a-z0-9_]+_'+roleSuffix+'$').test(expectedRole))
    throw Error('INVALID_ISOLATED_DB_IDENTITY');
  const rows=await prisma.$queryRawUnsafe('SELECT current_database() AS db,current_user AS role');
  if(rows.length!==1||rows[0].db!==expectedDatabase||rows[0].role!==expectedRole)
    throw Error('WRONG_DB_IDENTITY');
}
export async function buildReadOnlyPilot({prisma,expectedDatabase,expectedRole,sourceRoomId,cookieName}) {
  await assertIsolated(prisma,expectedDatabase,expectedRole,'read');
  return createPilotReadServer({sourceRoomId,cookieName,query:async(sql,params)=>{
    if(sql!==readSQL)throw Error('UNSUPPORTED_PILOT_QUERY');
    // Use only a fixed SQL statement; all external operands are bound.
    return {rows:await prisma.$queryRawUnsafe(readSQL,...params)};
  }});
}
export async function buildRefreshPilot({prisma,expectedDatabase,expectedRole,sourceRoomId,trustedReviewPublicKey,createPrismaImportDatabase}) {
  await assertIsolated(prisma,expectedDatabase,expectedRole,'refresh');
  // Wrap the raw Prisma transaction factory here, rather than requiring the
  // caller to remember the least-privilege lock translation.
  const db=fixedPilotLockAdapter({prisma,createPrismaImportDatabase,sourceRoomId,role:'refresh'});
  return createAclRefresh({db,sourceRoomId,trustedReviewPublicKey});
}
