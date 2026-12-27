const {evaluatePilotProbe}=require('../scripts/quadlet/check-pilot-https.cjs');
const assert=require('node:assert/strict');
const app='https://app.example.test/';
const api='https://api.example.test/healthz';
const team='https://team.example.test';
const login=team+'/cdn-cgi/access/login/synthetic';
const html='<html><title>ERP4 MVP PoC</title><div id="root"></div><script type="module" src="/assets/example.js"></script></html>';
const appProbe={phase:'authenticated',role:'app',expectedUrl:app,effectiveUrl:app,redirectCount:0,status:200,contentType:'text/html',body:html};
const apiProbe={phase:'authenticated',role:'api',expectedUrl:api,effectiveUrl:api,redirectCount:0,status:200,contentType:'application/json; charset=utf-8',body:'{"ok":true}'};
const anon={...apiProbe,phase:'anonymous',status:302,contentType:'text/html',body:'Access login required',protectedDataObserved:false,location:login,expectedAccessLoginOrigin:team};
const fixtures=[
 ['app shell',appProbe,true],
 ['health JSON',apiProbe,true],
 ['HTML login 200 app',{...appProbe,body:'<title>Access login</title>'},false],
 ['HTML login 200 API',{...apiProbe,contentType:'text/html',body:'<title>Access login</title>'},false],
 ['followed login',{...apiProbe,effectiveUrl:login,redirectCount:1},false],
 ['wrong health shape',{...apiProbe,body:'{"status":"ok"}'},false],
 ['wrong status',{...apiProbe,status:302},false],
 ['wrong URL',{...appProbe,effectiveUrl:'https://other.example.test/'},false],
 ['anonymous login',anon,true],
 ['anonymous 403',{...anon,status:403,location:undefined},true],
 ['anonymous 200',{...anon,status:200},false],
 ['anonymous unexpected redirect',{...anon,location:'https://other.example.test/login'},false],
 ['anonymous protected body',{...anon,protectedDataObserved:true},false],
 ['anonymous health leaked',{...anon,status:403,contentType:'application/json',body:'{"ok":true}'},false],
 ['anonymous evidence missing',{...anon,protectedDataObserved:undefined},false],
 ['path mismatch',{...apiProbe,expectedUrl:'https://api.example.test/auth/session',effectiveUrl:'https://api.example.test/auth/session'},false]
];
for(const [name,p,want] of fixtures){const r=evaluatePilotProbe(p);assert.equal(r.ok,want,name); console.log(name+': PASS '+r.reason);}
console.log(fixtures.length+'/'+fixtures.length+' PASS, no network requests');

