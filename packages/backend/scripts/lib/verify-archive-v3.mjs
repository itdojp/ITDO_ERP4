import {createHash,verify} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {importVerifiedBatch} from './importer-v3.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const assert=(c,code)=>{if(!c)throw Error(code)};
const id=v=>typeof v==='string'&&/^\d{1,30}$/.test(v);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const sec=v=>Number.isSafeInteger(v)&&v>=0&&v<=4102444800;
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const explicit=(e,k)=>obj(e)&&e.selectorKey===k&&['dom_attribute','fixed_link','time_attribute'].includes(e.kind)&&typeof e.attribute==='string'&&!!e.attribute;
const json=b=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));
function exactSourceSecond(c){
 if(!obj(c)||c.precision!=='second'||typeof c.raw!=='string')return null;
 if(c.format==='unix_seconds')return /^\d{1,10}$/.test(c.raw)&&sec(Number(c.raw))?Number(c.raw):null;
 if(c.format!=='iso_8601')return null;
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})$/.exec(c.raw);
 if(!m)return null;
 const [y,mo,d,h,mi,s]=m.slice(1,7).map(Number);
 if(y<1970||mo<1||mo>12||d<1||d>new Date(Date.UTC(y,mo,0)).getUTCDate()||h>23||mi>59||s>59)return null;
 const seconds=Date.parse(c.raw)/1000;
 return sec(seconds)?seconds:null;
}
const key=(i,j)=>i+':'+j;
const order=(x,y)=>x<y?-1:x>y?1:0;
// This is a review-candidate trust boundary. trustedKey, binding and selectors must come
// from controlled company infrastructure, NOT from the archive/upload/client.
export function verifyArchive({files,manifestBytes,signature}, trusted){
  assert(Buffer.isBuffer(manifestBytes)&&manifestBytes.length<=2000000&&Buffer.isBuffer(signature),'MANIFEST_FORMAT');
  assert(verify(null,manifestBytes,trusted.publicKey,signature),'MANIFEST_SIGNATURE');
  const m=json(manifestBytes);
  assert(id(trusted.sourceRoomId)&&id(trusted.collectorAccountId)&&sec(trusted.initialWatermark)&&Number.isSafeInteger(trusted.aclEpoch)&&trusted.aclEpoch>0&&Number.isFinite(trusted.nowMs),'TRUSTED_BINDING_SCHEMA');
  assert(obj(m)&&m.schema==='erp4-archive-attestation-v1'&&m.sourceRoomId===trusted.sourceRoomId&&m.collectorAccountId===trusted.collectorAccountId&&m.adapterId===trusted.adapterId&&m.profileId===trusted.profileId&&m.aclEpoch===trusted.aclEpoch&&m.initialWatermark===trusted.initialWatermark,'BINDING_MISMATCH');
  assert(m.coverage==='initial-complete'&&m.priorCursor===trusted.initialCursor&&m.priorCursor!==m.nextCursor,'COVERAGE_NOT_IMPLEMENTED');
  assert(typeof m.runId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(m.runId)&&Array.isArray(m.files)&&m.files.length>=3&&m.files.length<=1002&&Array.isArray(m.records)&&m.records.length<=100000,'MANIFEST_SCHEMA');
  assert(files instanceof Map&&files.size===m.files.length&&new Set(m.files.map(x=>x.name)).size===m.files.length,'INVENTORY_MISMATCH');
  const values=new Map();
  for(const f of m.files){
    assert(typeof f.name==='string'&&/^(run-(start|complete)\.json|\d{6}-viewport\.json)$/.test(f.name),'FILE_NAME');
    const b=files.get(f.name);
    assert(Buffer.isBuffer(b)&&b.length<=8000000&&b.length===f.bytes&&sha(b)===f.sha256,'RAW_BYTES_MISMATCH');
    values.set(f.name,json(b));
  }
  const start=values.get('run-start.json'), end=values.get('run-complete.json');
  const run=x=>obj(x)&&x.schema_version==='0.1.0'&&x.run_id===m.runId&&x.room_id===m.sourceRoomId;
  assert(run(start)&&run(end)&&start.source==='chatwork_browser_ui'&&start.adapter_id===m.adapterId&&start.selector_profile_id===m.profileId&&end.outcome==='completed'&&start.api_baseline_count===0,'RUN_METADATA');
  assert(iso(start.started_at)&&iso(end.completed_at)&&start.started_at<=end.completed_at&&Date.parse(end.completed_at)<=trusted.nowMs,'RUN_TIME');
  const names=[...values.keys()].filter(n=>n.endsWith('-viewport.json')).sort();
  const summary=end.summary;
  assert(obj(summary)&&summary.schemaVersion==='0.1.0'&&summary.runId===m.runId&&summary.roomId===m.sourceRoomId&&summary.startedAt===start.started_at&&summary.completedAt===end.completed_at&&summary.viewportCount===names.length&&summary.reachedBeginning===true&&summary.unresolvedCandidateCount===0&&summary.apiOverlap?.baselineCount===0,'SUMMARY_MISMATCH');
  const attest=new Map(); for(const r of m.records){assert(obj(r)&&Number.isSafeInteger(r.sequence)&&r.sequence>=1&&Number.isSafeInteger(r.index)&&r.index>=0,'REVIEW_SCHEMA');const k=key(r.sequence,r.index);assert(!attest.has(k),'REVIEW_DUPLICATE');attest.set(k,r);}
  const accepted=new Map();const evidence=[];let reached=false;let last=null;
  for(let i=1;i<=names.length;i++){
    const name=names[i-1],v=values.get(name);
    assert(name===String(i).padStart(6,'0')+'-viewport.json'&&run(v)&&v.sequence===i,'SEQUENCE_GAP');
    const o=v.observation;
    assert(obj(o)&&o.roomId===m.sourceRoomId&&o.adapterId===m.adapterId&&o.selectorProfileId===m.profileId&&o.sessionState==='authenticated'&&o.pageUrlRedacted===trusted.expectedRoomUrl,'VIEWPORT_IDENTITY');
    assert(iso(o.observedAt)&&o.observedAt>=start.started_at&&o.observedAt<=end.completed_at&&(!last||o.observedAt>=last),'VIEWPORT_TIME');last=o.observedAt;
    assert(Array.isArray(o.messages)&&o.messages.length===o.diagnostics?.messageElementCount&&Array.isArray(o.diagnostics.missingSelectorKeys)&&!o.diagnostics.missingSelectorKeys.length&&Array.isArray(o.diagnostics.ambiguousSelectorKeys)&&!o.diagnostics.ambiguousSelectorKeys.length,'SELECTOR_ISSUE');
    reached ||= o.beginningState==='reached';
    for(let j=0;j<o.messages.length;j++){
      const p=o.messages[j],k=key(i,j),a=attest.get(k);attest.delete(k);
      assert(obj(p)&&p.sourceQuality==='browser_only'&&Array.isArray(p.unresolvedReasons)&&!p.unresolvedReasons.length&&Array.isArray(p.extractionIssues)&&!p.extractionIssues.length&&id(p.messageId)&&id(p.authorAccountId)&&sec(p.sentAtUnixSeconds)&&obj(p.evidence),'UNRESOLVED_RECORD');
      assert(explicit(p.evidence.messageId,trusted.selectors.messageId)&&explicit(p.evidence.authorAccountId,trusted.selectors.author)&&explicit(p.evidence.sentAt,trusted.selectors.sentAt),'IDENTITY_EVIDENCE');
      assert(obj(a)&&typeof p.rawHtml==='string'&&a.messageId===p.messageId&&a.authorAccountId===p.authorAccountId&&a.sentSeconds===p.sentAtUnixSeconds&&a.rawHtmlHash===sha(Buffer.from(p.rawHtml,'utf8'))&&a.inventory==='no-files-tasks-replies'&&a.timePrecision==='explicit-utc-second'&&a.authorMapped===true&&exactSourceSecond(p.sentAtCapture)===p.sentAtUnixSeconds,'RECORD_ATTESTATION');
      // Raw storage has nullable edit/delete, task/reply inventory and provenance. In this limited
      // initial adapter we refuse ambiguity, edits and deletions rather than infer them.
      assert(p.edited===false&&p.deleted===false&&p.updatedAtUnixSeconds===null&&p.sentAtUnixSeconds<trusted.initialWatermark&&p.sentAtUnixSeconds<=Math.floor(Date.parse(o.observedAt)/1000),'VERSION_OR_WATERMARK');
      assert(Array.isArray(p.fileIds)&&!p.fileIds.length&&p.evidence.fileIds===null&&obj(p.fileIdScan)&&p.fileIdScan.configured===true&&p.fileIdScan.selectorKey==='file_id'&&p.fileIdScan.attribute===trusted.selectors.fileAttribute&&p.fileIdScan.matchedCount===0&&p.fileIdScan.invalidCount===0,'ATTACHMENT_INVENTORY');
      // A zero result is only a scan observation; the independent signed inventory must also explicitly cover cross-room references, task and reply marks.
      assert(a.inventoryReviewScope==='direct-and-referenced-files-tasks-replies','INVENTORY_SCOPE');
      assert(typeof p.visibleBody==='string'&&p.visibleBody.length>0&&p.visibleBody.length<=100000&&!p.visibleBody.includes('\0')&&obj(p.evidence.body)&&p.evidence.body.selectorKey===trusted.selectors.body&&a.safeBodyHash===sha(Buffer.from(p.visibleBody,'utf8')),'BODY_EVIDENCE');
      const rawHash=sha(files.get(name));const row={sourceMessageId:p.messageId,sourceAuthorId:p.authorAccountId,sentSeconds:p.sentAtUnixSeconds,version:p.sentAtUnixSeconds,parentSourceMessageId:null,historicalImport:true,classificationVerified:true,safeBody:p.visibleBody,deleted:false,explicitDeletionEvidence:false,attachmentsVerified:true,fileIds:[],rawHash};
      const prev=accepted.get(p.messageId);
      if(prev){const {rawHash:old,...x}=prev,{rawHash:next,...y}=row;assert(JSON.stringify(x)===JSON.stringify(y),'OVERLAP_CONFLICT');}
      else accepted.set(p.messageId,row);
      evidence.push({sourceMessageId:p.messageId,sequence:i,index:j,rawHash,rawHtmlHash:a.rawHtmlHash});
    }
  }
  assert(reached&&attest.size===0&&accepted.size>0&&accepted.size<=1000&&accepted.size===summary.uniqueAuthoritativeMessageCount,'COVERAGE_MISMATCH');
  const oldest=Math.min(...[...accepted.values()].map(r=>r.sentSeconds));
  assert(summary.oldestSentAtUnixSeconds===oldest&&accepted.get(summary.oldestMessageId)?.sentSeconds===oldest,'OLDEST_MISMATCH');
  const records=[...accepted.values()].sort((a,b)=>order(a.sourceMessageId,b.sourceMessageId));
  return {input:{sourceRoomId:m.sourceRoomId,batchId:m.runId,priorCursor:m.priorCursor,nextCursor:m.nextCursor,aclEpoch:m.aclEpoch,manifestHash:sha(manifestBytes),manifestVerified:true,continuityVerified:true,aclVerified:true,records},evidence};
}
export async function importArchive(db, archive, trusted){
  const {input,evidence}=verifyArchive(archive,trusted);
  const result=await importVerifiedBatch(db,{...input,evidence});
  return {...result,evidence}; // actual durable evidence inventory is a subsequent migration gate.
}
