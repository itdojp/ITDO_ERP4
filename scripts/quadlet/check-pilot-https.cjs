#!/usr/bin/env node
'use strict';
// Dedicated Cloudflare pilot probe. Not an ERP user-auth or ACL proof.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function origin(s) {
  const u = new URL(s);
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' ||
      u.search || u.hash || s.includes('?') || s.includes('#')) throw Error('invalid_origin');
  return u.origin;
}

function evaluatePilotProbe(p) {
  const deny = reason => ({ok:false,reason});
  const allow = reason => ({ok:true,reason});
  if (!['app','api'].includes(p.role) || !['anonymous','authenticated'].includes(p.phase))
    return deny('invalid_probe');
  let expected, actual;
  try { expected = new URL(p.expectedUrl); actual = new URL(p.effectiveUrl); }
  catch { return deny('invalid_url'); }
  if (expected.protocol !== 'https:' || actual.href !== expected.href || p.redirectCount !== 0)
    return deny('unexpected_redirect_or_url');
  if (expected.pathname !== (p.role === 'app' ? '/' : '/healthz') || expected.search || expected.hash)
    return deny('unexpected_probe_path');
  const type = String(p.contentType || '').split(';')[0].trim().toLowerCase();
  const html = typeof p.body === 'string' ? p.body : '';
  let payload;
  try { payload = JSON.parse(html); } catch {}
  const isHealth = type === 'application/json' && payload !== null &&
    typeof payload === 'object' && !Array.isArray(payload) &&
    Object.keys(payload).length === 1 && payload.ok === true && /^\s*\{\s*"ok"\s*:\s*true\s*\}\s*$/.test(html);
  const isApp = type === 'text/html' && /<title>ERP4 MVP PoC<\/title>/i.test(html) &&
    /<div\s+id=["']root["']\s*>\s*<\/div>/i.test(html) &&
    /<script\b[^>]*\btype=["']module["']/i.test(html);
  if (p.phase === 'authenticated') {
    if (p.status !== 200) return deny('authenticated_status');
    return (p.role === 'app' ? isApp : isHealth) ? allow('origin_shape') : deny('wrong_origin_shape');
  }
  if (p.protectedDataObserved !== false || isApp || isHealth)
    return deny('anonymous_response_not_safe');
  if ([401,403].includes(p.status)) return allow('edge_denied');
  if (![302,303,307,308].includes(p.status)) return deny('anonymous_status');
  try {
    const login = new URL(p.location);
    const team = new URL(p.expectedAccessLoginOrigin);
    if (team.protocol !== 'https:' || team.pathname !== '/' || team.search || team.hash ||
        login.username || login.password || login.origin !== team.origin ||
        !login.pathname.startsWith('/cdn-cgi/access/login/'))
      return deny('unexpected_login_redirect');
    return allow('edge_login_required');
  } catch { return deny('invalid_login_redirect'); }
}

// Strict, deliberately conservative. Unknown denial bodies are a HOLD, not
// proof of leakage and not considered safe by this adapter. Never print them.
function anonymousBodyRecognized(body, type) {
  if (body.length === 0) return true;
  return /^text\/plain(?:;|$)/i.test(type || '') &&
    ['Forbidden','Unauthorized','Access denied','Access login required'].includes(body.trim());
}

function credentialHeaders(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid() || stat.size > 8192)
      throw Error('invalid_credentials_file');
    const v = JSON.parse(fs.readFileSync(fd,'utf8'));
    if (!v || Object.keys(v).length !== 2 ||
        ![v.clientId,v.clientSecret].every(s=>typeof s==='string' && /^[A-Za-z0-9._-]{1,2048}$/.test(s)))
      throw Error('invalid_credentials_file');
    return 'CF-Access-Client-Id: '+v.clientId+'\nCF-Access-Client-Secret: '+v.clientSecret+'\n';
  } finally { fs.closeSync(fd); }
}

function probe({role, phase, expectedUrl, expectedAccessLoginOrigin, headers}) {
  let dir;
  try {
    if (!['app','api'].includes(role) || !['anonymous','authenticated'].includes(phase))
      return {ok:false,reason:'invalid_probe'};
    dir = fs.mkdtempSync(path.join(os.tmpdir(),'erp4-probe-'));
    const bodyFile = path.join(dir,'body');
    const headFile = path.join(dir,'headers');
    // Ignore .curlrc, never follow redirects, never use -k or --resolve.
    // Header values via stdin, never argv. Curl diagnostics not forwarded.
    const args = ['--disable','--silent','--proto','=https','--proto-redir','=https',
      '--max-redirs','0','--connect-timeout','10','--max-time','15','--max-filesize','65536',
      '--output',bodyFile,'--dump-header',headFile,'--write-out','%{json}'];
    if (phase === 'authenticated') {
      if (!headers) return {ok:false,reason:'credentials_required'};
      args.push('--header','@-');
    }
    args.push('--url',expectedUrl);
    const r = spawnSync('curl', args, {input:phase==='authenticated'?headers:'',encoding:'utf8',
      timeout:17000,maxBuffer:128*1024,windowsHide:true});
    if (r.error || r.status !== 0) return {ok:false,reason:'curl_transport_failed'};
    const metadata = JSON.parse(r.stdout);
    const rawHeaders = fs.readFileSync(headFile,'utf8');
    const blocks = rawHeaders.split(/\r?\n\r?\n/).filter(b=>/^HTTP\//.test(b));
    const last = blocks.at(-1) || '';
    const locations = [...last.matchAll(/^location:[ \t]*([^\r\n]*)/gim)].map(m=>m[1].trim());
    if (locations.length > 1) return {ok:false,reason:'ambiguous_location'};
    const body = fs.readFileSync(bodyFile,'utf8');
    const p = {role,phase,expectedUrl,expectedAccessLoginOrigin,
      effectiveUrl:metadata.url_effective,redirectCount:metadata.num_redirects,status:metadata.http_code,
      contentType:metadata.content_type,body,location:locations[0],
      protectedDataObserved:phase==='anonymous' && anonymousBodyRecognized(body,metadata.content_type) ? false : undefined};
    return {...evaluatePilotProbe(p),status:p.status};
  } catch { return {ok:false,reason:'probe_internal_failure'}; }
  finally { if (dir) fs.rmSync(dir,{recursive:true,force:true}); }
}

function main(argv) {
  let conf;
  try {
    if (argv.length !== 8) throw Error();
    const parsed = Object.create(null);
    for(let i=0;i<argv.length;i+=2) {
      if (!['--app-origin','--api-origin','--access-login-origin','--credentials-file'].includes(argv[i]) ||
          parsed[argv[i]] !== undefined) throw Error();
      parsed[argv[i]]=argv[i+1];
    }
    conf = {app:origin(parsed['--app-origin']),api:origin(parsed['--api-origin']),
      team:origin(parsed['--access-login-origin']),file:parsed['--credentials-file']};
  } catch {
    console.error('Usage: node check-pilot-https.cjs --app-origin HTTPS_ORIGIN --api-origin HTTPS_ORIGIN --access-login-origin HTTPS_ORIGIN --credentials-file PRIVATE_JSON');
    return 2;
  }
  let passed = true;
  for (const role of ['app','api']) {
    const r = probe({role,phase:'anonymous',expectedUrl:conf[role]+(role==='app'?'/':'/healthz'),expectedAccessLoginOrigin:conf.team});
    console.log('anonymous '+role+' '+(r.ok?'PASS':'HOLD')+' '+r.reason);
    passed &&= r.ok;
  }
  if(!passed) { console.log('authenticated SKIPPED anonymous gate not passed'); return 1; }
  let headers;
  try { headers=credentialHeaders(conf.file); }
  catch { console.log('authenticated HOLD invalid_credentials_file'); return 1; }
  for (const role of ['app','api']) {
    const r = probe({role,phase:'authenticated',expectedUrl:conf[role]+(role==='app'?'/':'/healthz'),expectedAccessLoginOrigin:conf.team,headers});
    console.log('authenticated '+role+' '+(r.ok?'PASS':'HOLD')+' '+r.reason);
    passed &&=r.ok;
  }
  console.log('LIMIT: edge denial and origin shape only; ERP user authentication and ACL not tested');
  return passed?0:1;
}
if(require.main===module) process.exitCode=main(process.argv.slice(2));
module.exports={evaluatePilotProbe,anonymousBodyRecognized};
