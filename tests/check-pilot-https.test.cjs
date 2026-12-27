'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const {spawn,execFileSync} = require('node:child_process');
const testRoot=fs.mkdtempSync(path.join(os.tmpdir(),'erp4-tls-test-'));
const script=path.join(__dirname,'../scripts/quadlet/check-pilot-https.cjs');
const secret='SYNTHETIC_TEST_SECRET_ONLY_123456';
const client='SYNTHETIC_TEST_CLIENT';
const sentinel='SYNTHETIC_PRIVATE_RESPONSE_NEVER_PRINT';
const key=path.join(testRoot,'server.key'),cert=path.join(testRoot,'server.crt'),creds=path.join(testRoot,'creds.json');
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
  '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE',
  '-keyout',key,'-out',cert],{stdio:'ignore'});
fs.writeFileSync(creds,JSON.stringify({clientId:client,clientSecret:secret}),{mode:0o600});
let scenario, team, hits=[];
const appHtml='<!doctype html><html><title>ERP4 MVP PoC</title><div id="root"></div><script type="module" src="/assets/main.js"></script></html>';
const server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},(req,res)=>{
  const id=req.headers['cf-access-client-id']; const token=req.headers['cf-access-client-secret'];
  const authed=id===client&&token===secret;
  hits.push({url:req.url,authed,hasCredential:!!id||!!token});
  if(req.url.startsWith('/cdn-cgi/')) {res.writeHead(200,{'Content-Type':'text/html'});return res.end('login '+sentinel);}
  const role=req.url==='/'?'app':'api';
  const response=(code,headers,body='')=>{res.writeHead(code,headers);res.end(body);};
  if(!authed) {
    if(scenario==='anon200') return response(200,{'Content-Type':'text/html'},'<title>Access login</title>');
    if(scenario==='anonleak') return response(403,{'Content-Type':'text/plain'},sentinel);
    if(scenario==='anonhealth') return response(403,{'Content-Type':'application/json'},'{"ok":true}');
    if(scenario==='anonhtml') return response(403,{'Content-Type':'text/html'},appHtml);
    if(scenario==='wrongredirect') return response(302,{Location:'https://other.invalid/cdn-cgi/access/login/'+sentinel});
    if(scenario==='duplicate') return response(302,['Location',team+'/cdn-cgi/access/login/one','Location',team+'/cdn-cgi/access/login/two']);
    if(scenario==='forbidden') return response(403,{'Content-Type':'text/plain'},'Forbidden');
    return response(302,{Location:team+'/cdn-cgi/access/login/synthetic?state='+sentinel});
  }
  if(scenario==='authlogin'&&role==='app') return response(200,{'Content-Type':'text/html'},'<title>Access login</title>'+sentinel);
  if(scenario==='apihtml'&&role==='api') return response(200,{'Content-Type':'text/html'},'<title>Access login</title>'+sentinel);
  if(scenario==='wronghealth'&&role==='api') return response(200,{'Content-Type':'application/json'},'{"status":"ok"}');
  if(scenario==='duplicatehealth'&&role==='api') return response(200,{'Content-Type':'application/json'},'{"ok":false,"ok":true}');
  if(scenario==='authredirect'&&role==='app') return response(302,{Location:team+'/cdn-cgi/access/login/synthetic?state='+sentinel});
  if(scenario==='oversize'&&role==='api') return response(200,{'Content-Type':'application/json','Content-Length':70000},'x'.repeat(70000));
  return role==='app'?response(200,{'Content-Type':'text/html'},appHtml):response(200,{'Content-Type':'application/json; charset=utf-8'},'{"ok":true}');
});
function run(args, trusted=true) {
  return new Promise(resolve=>{
    const env={...process.env,NO_PROXY:'localhost',no_proxy:'localhost'};
    delete env.CURL_CA_BUNDLE;
    delete env.SSL_CERT_FILE;
    if(trusted) env.CURL_CA_BUNDLE=cert;
    const p=spawn(process.execPath,[script,...args],{env});
    let out='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>out+=x);
    p.on('exit',code=>resolve({code,out}));
  });
}
(async()=>{
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    team='https://localhost:'+server.address().port;
    const args=['--app-origin',team,'--api-origin',team,'--access-login-origin',team,'--credentials-file',creds];
    const cases=[
      ['normal',0,4,'authenticated api PASS origin_shape'],
      ['forbidden',0,4,'anonymous app PASS edge_denied'],
      ['anon200',1,2,'authenticated SKIPPED'],
      ['anonleak',1,2,'anonymous app HOLD anonymous_response_not_safe'],
      ['anonhealth',1,2,'anonymous api HOLD anonymous_response_not_safe'],
      ['anonhtml',1,2,'anonymous app HOLD anonymous_response_not_safe'],
      ['wrongredirect',1,2,'unexpected_login_redirect'],
      ['duplicate',1,2,'ambiguous_location'],
      ['authlogin',1,4,'authenticated app HOLD wrong_origin_shape'],
      ['apihtml',1,4,'authenticated api HOLD wrong_origin_shape'],
      ['wronghealth',1,4,'authenticated api HOLD wrong_origin_shape'],
      ['duplicatehealth',1,4,'authenticated api HOLD wrong_origin_shape'],
      ['authredirect',1,4,'authenticated app HOLD authenticated_status'],
      ['oversize',1,4,'authenticated api HOLD curl_transport_failed']
    ];
    for(const [name,code,count,reason] of cases) {
      scenario=name;hits=[];
      const r=await run(args);
      assert.equal(r.code,code,name+' '+r.out);
      assert.equal(hits.length,count,name);
      if(name==='duplicate') {
        // curl versions can reject duplicate Location before our parser sees
        // the response. Both paths must fail closed and skip authentication.
        for(const role of ['app','api']) assert.match(r.out,new RegExp('anonymous '+role+' HOLD (ambiguous_location|curl_transport_failed)(?:\\n|$)'));
        assert.ok(r.out.includes('authenticated SKIPPED anonymous gate not passed'));
      } else assert.ok(r.out.includes(reason),name+' '+r.out);
      assert.ok(hits.slice(0,2).every(h=>!h.hasCredential));
      assert.ok(hits.slice(2).every(h=>h.authed));
      assert.ok(hits.every(h=>!h.url.startsWith('/cdn-cgi/')));
      for(const privateValue of [secret,client,sentinel]) assert.ok(!r.out.includes(privateValue),name+' leaked test value');
      console.log(name+': PASS');
    }
    scenario='normal';hits=[];
    const untrusted=await run(args,false);
    assert.equal(untrusted.code,1);assert.equal(hits.length,0);assert.ok(untrusted.out.includes('curl_transport_failed'));
    console.log('untrusted-local-certificate: PASS');
    hits=[]; fs.chmodSync(creds,0o644);
    const badmode=await run(args);
    assert.equal(badmode.code,1);assert.equal(hits.length,2);assert.ok(badmode.out.includes('invalid_credentials_file'));
    console.log('credential-mode-0644: PASS');
    hits=[];
    const maliciousArgs=args.slice();maliciousArgs[1]=team+'/?x='+sentinel;
    const badpath=await run(maliciousArgs);
    assert.equal(badpath.code,2);assert.equal(hits.length,0);assert.ok(!badpath.out.includes(sentinel));
    console.log('invalid-origin-query: PASS');
    console.log((cases.length+3)+'/'+(cases.length+3)+' PASS; actual curl over local verified TLS; synthetic credentials only');
  } finally {
    server.close();fs.rmSync(testRoot,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
