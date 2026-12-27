// Planning-only candidate: never executes a subprocess, opens a DB, or writes files.
// Model names/ownership from sanitized, independently collected dry-run evidence.
const label='io.itdo.erp4.pilot.synthetic'; // normalized volume.id is a SHA256 fingerprint of name/creation/mountpoint/label, not a Podman-native ID.
const fixed='00f61b7574f1e7ad80bb6dfe924c81ed9aeb1894';
const id=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-z0-9./_-]+@sha256:[a-f0-9]{64}$/.test(x);
export function plan(c,e,action){
 if(c?.mode!=='synthetic-only'||c?.base!==fixed||typeof c.run!=='string'||!/^[a-f0-9]{12}$/.test(c.run))throw Error('scope');
 if(e?.rootless!==true||e?.dedicatedUser!==true||e?.noMountedCompanyData!==true||e?.noRemotePodman!==true||e?.noInheritedConnection!==true)throw Error('host_boundary');
 const prefix='erp4-pilot-synthetic-'+c.run;
 const p=prefix+'-primary',v=prefix+'-data',pg=p+'-pg',s=prefix+'-pgpass';
 const rp=prefix+'-restore',rv=prefix+'-restore-data',rpg=rp+'-pg',rs=prefix+'-restore-pgpass';
 const names=[p,v,pg,s,rp,rv,rpg,rs];
 if(!Array.isArray(e.resources)||e.resources.some(x=>!x||typeof x.name!=='string'))throw Error('inventory');
 const lookup=name=>{const found=e.resources.filter(x=>x.name===name);if(found.length>1)throw Error('ambiguous_resource');return found[0]};
 const owned=(name,kind)=>{const x=lookup(name);if(x?.kind!==kind||x?.label!==label||x?.run!==c.run||!(kind==='secret'?typeof x.id==='string'&&/^[A-Za-z0-9]{12,128}$/.test(x.id):id(x.id)))throw Error('ownership');return x};
 const absent=ns=>{if(ns.some(n=>lookup(n)))throw Error('already_exists')};
 if(!digest(c.postgresImage)||!digest(c.infraImage)||e.localPinnedImages?.[c.postgresImage]!==true||e.localPinnedImages?.[c.infraImage]!==true)throw Error('image');
 const lab=['--label',label+'='+c.run];
 const create=(pn,vn,gn,sn)=>[
  ['podman','volume','create',...lab,vn],
  ['podman','pod','create','--name',pn,...lab,'--infra=true','--share=net','--network=none','--infra-image',c.infraImage],
  ['podman','create','--name',gn,'--pod',pn,...lab,'--pull=never','--secret',sn,'--env','POSTGRES_PASSWORD_FILE=/run/secrets/'+sn,'--env','POSTGRES_DB=erp4_pilot_acl','--env','POSTGRES_USER=erp4_pilot_acl_admin','--volume',vn+':/var/lib/postgresql/data:Z,nocreate',c.postgresImage,'postgres','-c','listen_addresses=127.0.0.1','-c','timezone=UTC'],
  ['podman','start',gn]
 ];
 function secret(name){const x=owned(name,'secret');if(x.synthetic!==true)throw Error('secret_scope');return x}
 function pgBoundary(pn,vn,gn){
  const pod=owned(pn,'pod'),vol=owned(vn,'volume'),db=owned(gn,'container');
  if(pod.network!=='none'||pod.sharedNet!==true||pod.publishedPorts!==0||pod.foreignMembers!==0||db.podId!==pod.id||db.volumeId!==vol.id||db.image!==c.postgresImage||db.publicBind!==false||db.privileged!==false||db.hostMounts!==0)throw Error('runtime_boundary');
  return {pod,db,vol};
 }
 if(action==='create-primary'){
  secret(s);absent([p,v,pg,rp,rv,rpg,rs]);
  return {commands:create(p,v,pg,s),check:'Re-observe rootless/no-publish/net namespace, owned IDs, pg_isready; then Prisma migrations and role SQL/fixture. No production launcher or tunnel in this network-none plan.'};
 }
 if(action==='backup'){
  const {db}=pgBoundary(p,v,pg);
  if(db.running!==true||e.readersStopped!==true||e.writersStopped!==true||e.aclState!=='pending'||e.syntheticRowsOnly!==true||e.backupOutputAbsent!==true||e.privateBackupDirectory!==true)throw Error('backup_gate');
  return {commands:[['podman','exec',db.id,'pg_dump','-U','erp4_pilot_acl_admin','-d','erp4_pilot_acl','--format=custom']],output:'stdout -> exclusive 0600 new file, no shell redirection into existing file; compute SHA-256 separately. Do not print archive.',check:'Verify canonical hash, nonempty, owner and mode. Do not export auth secrets or role credentials.'};
 }
 if(action==='stop-primary'){
  const {pod}=pgBoundary(p,v,pg);if(e.readersStopped!==true||e.writersStopped!==true)throw Error('stop_gate');
  return {commands:[['podman','pod','stop','--time','10',pod.id]],check:'Verify exact pod stopped; preserve volume and secret. No remove/prune.'};
 }
 if(action==='create-restore'){
  const {pod,db,vol}=pgBoundary(p,v,pg);if(pod.running!==false||db.running!==false)throw Error('primary_not_stopped');
  if(!e.backup||!id(e.backup.sha256)||e.backup.verified!==true||e.backup.synthetic!==true||e.backup.sourceVolumeId!==vol.id||e.backup.mode!=='0600')throw Error('backup_gate');
  secret(rs);absent([rp,rv,rpg]);return {commands:create(rp,rv,rpg,rs),check:'Restore target must be fresh; roles (same names, new synthetic credentials), not migrations/table schema before pg_restore. Verify exact separate pod/db/volume IDs.'};
 }
 if(action==='restore'){
  const a=pgBoundary(p,v,pg),b=pgBoundary(rp,rv,rpg);
  if(a.pod.running!==false||a.db.running!==false||b.pod.id===a.pod.id||b.db.id===a.db.id||b.vol.id===a.vol.id||b.db.running!==true||e.restoreFresh!==true||e.restoreRolesReady!==true||e.restoreSchemaEmpty!==true||e.restoreNoPublicConnect!==true)throw Error('restore_boundary');
  if(!e.backup||!id(e.backup.sha256)||e.backup.verified!==true||e.backup.synthetic!==true||e.backup.sourceVolumeId!==a.vol.id||e.backup.mode!=='0600')throw Error('backup_gate');
  return {commands:[['podman','exec','-i',b.db.id,'pg_restore','-U','erp4_pilot_acl_admin','-d','erp4_pilot_acl','--exit-on-error']],input:'verified private archive via stdin, no --clean/--no-owner; restore database-level CONNECT boundary separately',check:'Recheck grant/owner/definer/synthetic rows, pending read closed, fresh proof only, negative roles, then stop restore. Never restore over primary.'};
 }
 if(action==='stop-restore'){const {pod}=pgBoundary(rp,rv,rpg);if(e.readersStopped!==true||e.writersStopped!==true)throw Error('stop_gate');return {commands:[['podman','pod','stop','--time','10',pod.id]],check:'Verify stopped; preserve synthetic volume for review.'};}
 throw Error('unsupported_action');
}

