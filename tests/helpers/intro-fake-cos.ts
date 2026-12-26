import {createServer} from 'node:http';
import {randomUUID,createHash,createHmac} from 'node:crypto';

// Local RAM-only COS: no cloud account, CORS, credentials, or filesystem writes.
type ObjectValue={type:string;data:Buffer;version?:string};

export async function fakeIntroCos(){
  const objects=new Map<string,ObjectValue>(),versions=new Map<string,ObjectValue>(),uploads=new Map<string,{key:string;type:string;parts:Map<number,Buffer>}>();
  const operations:{method:string;key:string;part?:number;bytes:number;kind:string}[]=[];
  const failParts=new Map<number,number>();let failAborts=0,delayPartMs=0,versioned=false;
  function store(key:string,value:ObjectValue){
    if(versioned){value={...value,version:randomUUID()};versions.set(key+'\n'+value.version,value);}
    objects.set(key,value);
  }
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url!,'http://fixture'),key=url.pathname,q=url.searchParams;
    // Independently verify the canonical signature, including multipart queries.
    const enc=(s:string)=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    const names=(q.get('q-header-list')||'').split(';'),paramNames=(q.get('q-url-param-list')||'').split(';').filter(Boolean);
    const rawParams=[...q].filter(([k])=>!k.startsWith('q-')).map(([k,v])=>[enc(k.toLowerCase()),enc(v)]).sort(([a],[b])=>a<b?-1:a>b?1:0);
    const canonicalHeaders=names.map(n=>n+'='+enc(String(req.headers[n]))).join('&');
    const canonical=(req.method||'').toLowerCase()+'\n'+key+'\n'+rawParams.map(p=>p.join('=')).join('&')+'\n'+canonicalHeaders+'\n';
    const hmac=(k:string,v:string)=>createHmac('sha1',k).update(v).digest('hex'),time=q.get('q-key-time')||'';
    const signature=hmac(hmac('fixture',time),'sha1\n'+time+'\n'+createHash('sha1').update(canonical).digest('hex')+'\n');
    if(signature!==q.get('q-signature')||rawParams.map(([k])=>k).join(';')!==paramNames.join(';')){req.resume();res.writeHead(403).end();return;}
    const chunks:Buffer[]=[];for await(const b of req)chunks.push(Buffer.from(b));const body=Buffer.concat(chunks);
    const part=q.has('partNumber')?Number(q.get('partNumber')):undefined;
    const kind=q.has('uploads')?'initiate':q.has('uploadId')?(req.method==='PUT'?'part':req.method==='POST'?'complete':'abort'):'object';
    operations.push({method:req.method!,key,part,bytes:body.length,kind});
    if(kind==='initiate'){
      const id=randomUUID()+'+/=';uploads.set(id,{key,type:String(req.headers['content-type']),parts:new Map()});
      res.writeHead(200,{'content-type':'application/xml'}).end('<InitiateMultipartUploadResult><UploadId>'+id+'</UploadId></InitiateMultipartUploadResult>');return;
    }
    if(kind!=='object'){
      const id=q.get('uploadId')!,upload=uploads.get(id);if(!upload){res.writeHead(404).end('<Error><Code>NoSuchUpload</Code></Error>');return;}
      if(upload.key!==key){res.writeHead(400).end();return;}
      if(kind==='abort'){if(failAborts-->0){res.writeHead(503).end();return;}uploads.delete(id);res.writeHead(204).end();return;}
      if(kind==='part'){
        if((failParts.get(part!)||0)>0){failParts.set(part!,failParts.get(part!)!-1);res.writeHead(503).end();return;}
        if(delayPartMs)await new Promise(resolve=>setTimeout(resolve,delayPartMs));
        if(!uploads.has(id)){res.writeHead(404).end();return;}
        upload.parts.set(part!,body);res.writeHead(200,{etag:'"'+createHash('md5').update(body).digest('hex')+'"'}).end();return;
      }
      const numbers=[...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map(m=>Number(m[1]));
      if(!numbers.length||numbers.some((n,i)=>n!==i+1||!upload.parts.has(n))){res.writeHead(400).end();return;}
      store(key,{type:upload.type,data:Buffer.concat(numbers.map(n=>upload.parts.get(n)!))});uploads.delete(id);
      res.writeHead(200).end('<CompleteMultipartUploadResult><ETag>done</ETag></CompleteMultipartUploadResult>');return;
    }
    if(req.method==='PUT'){store(key,{type:String(req.headers['content-type']),data:body});res.writeHead(200).end();return;}
    if(req.method==='DELETE'){objects.delete(key);res.writeHead(204).end();return;}
    const value=q.has('versionId')?versions.get(key+'\n'+q.get('versionId')):objects.get(key);if(!value){res.writeHead(404).end();return;}
    const etag='"'+createHash('md5').update(value.data).digest('hex')+'"';
    if(req.headers['if-match']&&req.headers['if-match']!==etag){res.writeHead(412).end();return;}
    const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range??'');
    const start=range?Number(range[1]):0,end=range?.[2]?Math.min(Number(range[2]),value.data.length-1):value.data.length-1;
    if(start>end){res.writeHead(416,{'content-range':'bytes */'+value.data.length}).end();return;}
    const data=value.data.subarray(start,end+1);
    res.writeHead(range?206:200,{'content-type':value.type,etag,'accept-ranges':'bytes','content-length':data.length,...(value.version?{'x-cos-version-id':value.version}:{}),
      ...(range?{'content-range':'bytes '+start+'-'+end+'/'+value.data.length}:{})});
    res.end(req.method==='HEAD'?undefined:data);
  });
  let origin='';
  for(let attempt=0;;attempt++){
    const port=19000+Math.floor(Math.random()*1000);
    try{await new Promise<void>((resolve,reject)=>{const fail=(e:Error)=>reject(e);server.once('error',fail);server.listen(port,'127.0.0.1',()=>{server.off('error',fail);resolve();});});origin='http://127.0.0.1:'+port;break;}
    catch(e){if((e as any).code!=='EADDRINUSE'||attempt>=30)throw e;}
  }
  return {objects,versions,uploads,operations,failParts,set versioned(v:boolean){versioned=v;},get delayPartMs(){return delayPartMs;},set delayPartMs(v:number){delayPartMs=v;},set failAborts(v:number){failAborts=v;},
    storage:{cosOrigin:origin,cdnOrigin:origin,secretId:'fixture',secretKey:'fixture',cdnKey:'fixture'},
    close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
