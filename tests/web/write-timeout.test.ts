import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const compiled=ts.transpileModule(readFileSync(new URL('../../src/web/lib/http.ts',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
function fixture(fetcher:(url:string,options:any)=>Promise<any>){
  const exports:any={},deadlines:number[]=[];
  runInNewContext(compiled,{
    exports,AbortController,DOMException,FormData,URL,Date,JSON,Headers,
    setTimeout:(fn:()=>void,ms:number)=>{deadlines.push(ms);return setTimeout(fn,5);},clearTimeout,
    require:(name:string)=>name==='../utils/perf'?{measuredFetch:fetcher,configurePerf:()=>{}}:
      name==='../utils/bridge'?{nativeAuthBridge:()=>null}:name==='../../shared/media-expiry'?{MEDIA_RENEW_MARGIN:0,responseMediaExpiry:()=>Infinity}:
      name==='../utils/build-refresh'?{noteServerBuild:()=>{},withWebUpload:(upload:()=>Promise<unknown>)=>upload()}:
      name==='../../shared/web-build'?{WEB_BUILD_HEADER:'x-haomai-build'}: {},
  });
  return {api:exports.api,deadlines};
}
const hanging=(_url:string,{signal}:any)=>new Promise((_,reject)=>{
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
});
const ok=()=>({ok:true,status:200,headers:new Headers(),text:async()=>'{"saved":true}'});

for(const method of ['PATCH','PUT'])test(method+' 默认每次20秒，超时只重试一次',async()=>{
  let calls=0;
  const f=fixture(async(...args)=>{calls++;return hanging(...args);});
  await assert.rejects(f.api('/workspace/videos/test',{method,body:{description:'synthetic'}}),{code:'TIMEOUT'});
  assert.equal(calls,2);assert.deepEqual(f.deadlines,[20_000,20_000]);
});
test('PATCH 超时后的重试可以成功，服务端错误和网络错误不重试',async()=>{
  let calls=0;
  const f=fixture(async(...args)=>++calls===1?hanging(...args):ok());
  assert.equal((await f.api('/test',{method:'PATCH'})).saved,true);assert.equal(calls,2);
  for(const fail of [()=>Promise.reject(Error('network')),()=>Promise.resolve({ok:false,status:409,headers:new Headers(),text:async()=>'{"code":"CONFLICT","message":"conflict"}'})]){
    calls=0;const g=fixture(async()=>{calls++;return fail();});
    await assert.rejects(g.api('/test',{method:'PATCH'}));assert.equal(calls,1);
  }
});
test('POST、DELETE 没有默认20秒限制；显式超时报错且不自动重试',async()=>{
  for(const method of ['POST','DELETE']){
    const f=fixture(async(_url,options)=>{assert.equal(options.signal,undefined);return ok();});
    await f.api('/create',{method,body:{title:'synthetic'}});assert.deepEqual(f.deadlines,[]);
  }
  let calls=0;const g=fixture(async(...args)=>{calls++;return hanging(...args);});
  await assert.rejects(g.api('/create',{method:'POST',body:{title:'synthetic'},timeoutMs:80}),{code:'TIMEOUT'});
  assert.equal(calls,1);assert.deepEqual(g.deadlines,[80]);
});
test('读请求和上传没有默认20秒限制；上传的显式超时也不重试',async()=>{
  const f=fixture(async(_url,options)=>{assert.equal(options.signal,undefined);return ok();});
  await f.api('/read');await f.api('/upload',{method:'POST',files:[]});
  assert.deepEqual(f.deadlines,[]);
  let calls=0;const g=fixture(async(...args)=>{calls++;return hanging(...args);});
  await assert.rejects(g.api('/upload',{method:'PUT',files:[],timeoutMs:80}),{code:'TIMEOUT'});
  assert.equal(calls,1);assert.deepEqual(g.deadlines,[80]);
});
test('超时也覆盖已收到响应头但一直收不完的正文',async()=>{
  let calls=0;
  const f=fixture(async(_url,options)=>{calls++;return {...ok(),text:()=>hanging('',options)};});
  await assert.rejects(f.api('/test',{method:'PATCH',timeoutMs:90}),{code:'TIMEOUT'});
  assert.equal(calls,2);
});
