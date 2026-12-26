import {existsSync,lstatSync,readdirSync,readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32,deflateRawSync} from 'node:zlib';
import {ApiError} from '../../auth/auth.js';

export type ZipEntryInput={
  name:string;
  data:Buffer|string;
};

const UTF8_FLAG=0x0800;
const VERSION_20=20;
const METHOD_STORE=0;
const METHOD_DEFLATE=8;
const CHINA_OFFSET_MS=8*60*60_000;

function dosDateTime(timestampMs:number){
  const d=new Date(timestampMs+CHINA_OFFSET_MS);
  const year=Math.max(1980,Math.min(2107,d.getUTCFullYear()));
  const month=d.getUTCMonth()+1;
  const day=d.getUTCDate();
  const hours=d.getUTCHours();
  const minutes=d.getUTCMinutes();
  const seconds=d.getUTCSeconds();
  const time=((hours&0x1f)<<11)|((minutes&0x3f)<<5)|((seconds>>1)&0x1f);
  const date=(((year-1980)&0x7f)<<9)|((month&0x0f)<<5)|(day&0x1f);
  return {time,date};
}

/**
 * 构建纯标准库 PKWARE ZIP（含 UTF-8 标志位 bit 11 = 0x0800），
 * 确保 Windows 资源管理器、PowerShell Expand-Archive、yauzl、Python zipfile 解压中文文件名零乱码。
 */
export function buildUtf8Zip(entries:ZipEntryInput[],now=Date.now()):Buffer{
  const {time,date}=dosDateTime(now);
  const localParts:Buffer[]=[];
  const centralParts:Buffer[]=[];
  let offset=0;

  for(const entry of entries){
    const normalizedName=entry.name.replaceAll('\\','/').replace(/^\/+/u,'');
    if(!normalizedName||normalizedName.includes('..')){
      throw new Error(`非法 ZIP 文件路径: ${entry.name}`);
    }
    const nameBuf=Buffer.from(normalizedName,'utf8');
    const rawBuf=typeof entry.data==='string'?Buffer.from(entry.data,'utf8'):entry.data;
    const crc=crc32(rawBuf)>>>0;

    let method=METHOD_STORE;
    let bodyBuf=rawBuf;
    if(rawBuf.length>0){
      const deflated=deflateRawSync(rawBuf,{level:6});
      if(deflated.length<rawBuf.length){
        method=METHOD_DEFLATE;
        bodyBuf=deflated;
      }
    }

    const localHeader=Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50,0);
    localHeader.writeUInt16LE(VERSION_20,4);
    localHeader.writeUInt16LE(UTF8_FLAG,6);
    localHeader.writeUInt16LE(method,8);
    localHeader.writeUInt16LE(time,10);
    localHeader.writeUInt16LE(date,12);
    localHeader.writeUInt32LE(crc,14);
    localHeader.writeUInt32LE(bodyBuf.length,18);
    localHeader.writeUInt32LE(rawBuf.length,22);
    localHeader.writeUInt16LE(nameBuf.length,26);
    localHeader.writeUInt16LE(0,28);

    localParts.push(localHeader,nameBuf,bodyBuf);

    const centralHeader=Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50,0);
    centralHeader.writeUInt16LE(VERSION_20,4);
    centralHeader.writeUInt16LE(VERSION_20,6);
    centralHeader.writeUInt16LE(UTF8_FLAG,8);
    centralHeader.writeUInt16LE(method,10);
    centralHeader.writeUInt16LE(time,12);
    centralHeader.writeUInt16LE(date,14);
    centralHeader.writeUInt32LE(crc,16);
    centralHeader.writeUInt32LE(bodyBuf.length,20);
    centralHeader.writeUInt32LE(rawBuf.length,24);
    centralHeader.writeUInt16LE(nameBuf.length,28);
    centralHeader.writeUInt16LE(0,30);
    centralHeader.writeUInt16LE(0,32);
    centralHeader.writeUInt16LE(0,34);
    centralHeader.writeUInt16LE(0,36);
    centralHeader.writeUInt32LE(0,38);
    centralHeader.writeUInt32LE(offset,42);

    centralParts.push(centralHeader,nameBuf);
    offset+=localHeader.length+nameBuf.length+bodyBuf.length;
  }

  const centralBuf=Buffer.concat(centralParts);
  const eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);
  eocd.writeUInt16LE(0,4);
  eocd.writeUInt16LE(0,6);
  eocd.writeUInt16LE(entries.length,8);
  eocd.writeUInt16LE(entries.length,10);
  eocd.writeUInt32LE(centralBuf.length,12);
  eocd.writeUInt32LE(offset,16);
  eocd.writeUInt16LE(0,20);

  return Buffer.concat([...localParts,centralBuf,eocd]);
}

const SKIP_NAMES=new Set(['__pycache__','.git','.gitattributes','tests','install-config.json','config.json']);
const CRLF_EXTS=['.bat','.ps1','.txt'];
const moduleDir=dirname(fileURLToPath(import.meta.url));

export function resolveHmAgentAssetsDir():string{
  const adjacent=join(moduleDir,'assets','hm-agent');
  if(existsSync(adjacent))return adjacent;
  const srcFallback=resolve('src','server','assets','hm-agent');
  if(existsSync(srcFallback))return srcFallback;
  throw new ApiError(500,'EDITING_AGENT_ASSETS_MISSING','服务器缺少剪辑监工安装包文件，请联系管理员检查构建产物');
}

export function readHmAgentAssetEntries(assetsDir=resolveHmAgentAssetsDir()):ZipEntryInput[]{
  const entries:ZipEntryInput[]=[];
  const walk=(currentDir:string,prefix:string)=>{
    const names=readdirSync(currentDir).sort((a,b)=>a.localeCompare(b,'en'));
    for(const name of names){
      if(SKIP_NAMES.has(name)||name.endsWith('.pyc')||name.endsWith('.pyo'))continue;
      const full=join(currentDir,name);
      const stat=lstatSync(full);
      if(stat.isSymbolicLink())continue;
      const rel=prefix?`${prefix}/${name}`:name;
      if(stat.isDirectory()){
        walk(full,rel);
      }else if(stat.isFile()){
        let data=readFileSync(full);
        if(CRLF_EXTS.some(ext=>name.toLowerCase().endsWith(ext))){
          data=Buffer.from(data.toString('utf8').replace(/\r?\n/g,'\r\n'),'utf8');
        }
        entries.push({name:rel,data});
      }
    }
  };
  walk(assetsDir,'');
  if(!entries.length){
    throw new ApiError(500,'EDITING_AGENT_ASSETS_MISSING','服务器剪辑监工安装包目录为空');
  }
  return entries;
}
