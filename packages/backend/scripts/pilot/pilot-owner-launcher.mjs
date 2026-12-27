// Executable only: production dependency wiring is fixed; no injected verifier, key, endpoints, or test flags.
import {createRemoteJWKSet} from 'jose';
import {PrismaClient} from '@prisma/client';
import {PrismaPg} from '@prisma/adapter-pg';
import {buildReadOnlyPilot} from './pilot-prisma-bind.mjs';
import * as auth from '../../dist/services/authGateway.js';
import {config} from './pilot-http-policy.mjs';
import {createOwnerPilotHttp,makeAccessVerifier} from './pilot-owner-http.mjs';
async function main(){
const c=config(process.env);
const mk=url=>new PrismaClient({adapter:new PrismaPg({connectionString:url})});
const read=mk(c.readUrl),issuer=mk(c.authUrl);
try{
const key=createRemoteJWKSet(new URL(c.issuer+'/cdn-cgi/access/certs'));
async function checkDb(db,role){const rows=await db.$queryRawUnsafe('SELECT current_database() AS db,current_user AS role');if(rows.length!==1||rows[0].db!==c.dbName||rows[0].role!==c.dbName+'_'+role)throw Error('DB_IDENTITY')}
const cookies=auth.buildAuthCookieHeaders();
if(cookies.sessionCookieName!=='erp4_pilot_session'||cookies.flowCookieName!=='erp4_pilot_flow'||cookies.csrfCookieName!=='erp4_pilot_csrf'||cookies.secureCookie!==true)throw Error('COOKIE_CONFIG');
await checkDb(issuer,'auth');
const bff=await buildReadOnlyPilot({prisma:read,expectedDatabase:c.dbName,expectedRole:c.dbName+'_read',sourceRoomId:c.room,cookieName:cookies.sessionCookieName});
const server=createOwnerPilotHttp({c,issuer,bff,auth,verifyAccess:makeAccessVerifier(c,key)});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(c.port,'127.0.0.1',resolve);});
async function stop(){server.close();await Promise.allSettled([read.$disconnect(),issuer.$disconnect()]);}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
}catch{await Promise.allSettled([read.$disconnect(),issuer.$disconnect()]);throw Error('PILOT_STARTUP_HOLD');}
}
main().catch(()=>{console.error('PILOT_STARTUP_HOLD');process.exitCode=1;});
