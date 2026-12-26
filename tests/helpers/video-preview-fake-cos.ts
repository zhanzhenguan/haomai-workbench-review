import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

export function fixtureMp4(payload:Buffer|string='fixture frames',movieMetadata:Buffer|string='metadata'){
  const box=(type:string,data:Buffer|string)=>{
    const content=Buffer.from(data),header=Buffer.alloc(8);
    header.writeUInt32BE(content.length+8);
    header.write(type,4,'ascii');
    return Buffer.concat([header,content]);
  };
  return Buffer.concat([box('ftyp','isom'),box('moov',movieMetadata),box('mdat',payload)]);
}

export async function fakeVideoCos(port=0){
  const objects=new Map<string,{type:string;data:Buffer;cacheControl?:string}>();
  const getCounts=new Map<string,number>();
  const server=createServer(async(req,res)=>{
    const path=(req.url??'/').split('?')[0];
    if(req.method==='GET')getCounts.set(path,(getCounts.get(path)||0)+1);
    const source=req.headers['x-cos-copy-source'];
    if(req.method==='PUT'&&typeof source==='string'){
      const object=objects.get(new URL('http://'+source).pathname);
      if(!object){res.writeHead(404).end();return;}
      objects.set(path,{...object,data:Buffer.from(object.data)});
      res.writeHead(200,{'content-type':'application/xml'}).end('<CopyObjectResult></CopyObjectResult>');
      return;
    }
    if(req.method==='DELETE'){objects.delete(path);res.writeHead(204).end();return;}
    if(req.method==='PUT'){
      const chunks:Buffer[]=[];
      for await(const chunk of req)chunks.push(Buffer.from(chunk));
      objects.set(path,{type:req.headers['content-type']??'',data:Buffer.concat(chunks),...(req.headers['cache-control']?{cacheControl:String(req.headers['cache-control'])}:{})});
      res.writeHead(200).end();
      return;
    }
    const object=objects.get(path);
    if(!object){res.writeHead(404).end();return;}
    const length=object.data.length;
    const headers={'content-type':object.type,'accept-ranges':'bytes','cross-origin-resource-policy':'cross-origin',...(object.cacheControl?{'cache-control':object.cacheControl}:{})};
    if(req.method==='HEAD'){res.writeHead(200,{...headers,'content-length':length}).end();return;}
    const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range??'');
    if(range){
      const start=Number(range[1]),end=range[2]?Math.min(length-1,Number(range[2])):length-1;
      if(start>=length||end<start){res.writeHead(416,{'content-range':'bytes */'+length}).end();return;}
      res.writeHead(206,{...headers,'content-range':'bytes '+start+'-'+end+'/'+length,'content-length':end-start+1});
      res.end(object.data.subarray(start,end+1));
      return;
    }
    res.writeHead(200,{...headers,'content-length':length}).end(object.data);
  });
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
  });
  return {origin:'http://127.0.0.1:'+(server.address() as AddressInfo).port,objects,getCounts,
    close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}
