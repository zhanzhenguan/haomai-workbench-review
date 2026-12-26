// Only read bounded MP4 metadata. Skipping mdat avoids downloading the video to validate delivery.
export async function producerVideoDuration(url:string,bytes:number){
 const signal=AbortSignal.timeout(15000),windowSize=64*1024;
 let start=-1,cache=Buffer.alloc(0),requests=0;
 async function read(offset:number,size:number){
  if(offset<0||offset+size>bytes)throw Error('MP4 box outside file');
  if(offset<start||offset+size>start+cache.length){
   if(++requests>16)throw Error('MP4 metadata exceeds read limit');
   const end=Math.min(bytes-1,offset+windowSize-1);
   const response=await fetch(url,{headers:{Range:'bytes='+offset+'-'+end},signal,redirect:'error'});
   if(response.status!==206||response.headers.get('content-range')!=='bytes '+offset+'-'+end+'/'+bytes||
      Number(response.headers.get('content-length'))!==end-offset+1){
    await response.body?.cancel();throw Error('MP4 metadata range unavailable');
   }
   const reader=response.body!.getReader();
   start=offset;cache=Buffer.alloc(end-offset+1);let size=0;
   try{
    for(;;){
     const {done,value}=await reader.read();if(done)break;
     if(size+value.length>cache.length){await reader.cancel();throw Error('MP4 metadata range too large');}
     cache.set(value,size);size+=value.length;
    }
   }finally{reader.releaseLock();}
   if(size!==cache.length)throw Error('MP4 metadata range incomplete');
  }
  return cache.subarray(offset-start,offset-start+size);
 }
 async function find(type:string,offset:number,end:number){
  for(let count=0;count<256&&offset+8<=end;count++){
   const header=await read(offset,8),small=header.readUInt32BE();
   const name=header.toString('ascii',4,8),wide=small===1;
   const size=wide?Number((await read(offset+8,8)).readBigUInt64BE()):small||end-offset;
   const content=offset+(wide?16:8);
   if(!Number.isSafeInteger(size)||offset+size>end||offset+size<content)break;
   if(name===type)return {content,end:offset+size};
   offset+=size;
  }
  throw Error('MP4 duration box missing');
 }
 const moov=await find('moov',0,bytes),movie=await find('mvhd',moov.content,moov.end);
 const version=(await read(movie.content,1))[0],wide=version===1;
 const offset=movie.content+(wide?20:12),size=wide?12:8;
 if(version>1||offset+size>movie.end)throw Error('MP4 duration box invalid');
 const timing=await read(offset,size),scale=timing.readUInt32BE();
 const ticks=wide?Number(timing.readBigUInt64BE(4)):timing.readUInt32BE(4);
 const duration=ticks/scale;
 if(!Number.isFinite(duration)||duration<=0||!Number.isSafeInteger(ticks))throw Error('MP4 duration invalid');
 return duration;
}
