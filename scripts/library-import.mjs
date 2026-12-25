import {readdir,readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,basename,dirname,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createInterface,emitKeypressEvents} from 'node:readline';
import sharp from 'sharp';

const imageExt=/\.(jpg|jpeg|png|webp)$/i;
async function files(root){const out=[];for(const e of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const p=join(root,e.name);if(e.isDirectory())out.push(...await files(p));else if(e.isFile())out.push(p);}return out;}
const mime=p=>({'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.wav':'audio/wav'})[extname(p).toLowerCase()];
export function wavDuration(b){
 if(b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'||b.readUInt32LE(4)+8!==b.length)throw Error('INVALID_WAV');
 let rate=0,length=0,align=0,format=false,p=12;
 while(p+8<=b.length){const k=b.toString('ascii',p,p+4),n=b.readUInt32LE(p+4),at=p+8;if(at+n>b.length)throw Error('INVALID_WAV');
  if(k==='fmt '){if(n<16||format)throw Error('INVALID_WAV');const codec=b.readUInt16LE(at),channels=b.readUInt16LE(at+2),hz=b.readUInt32LE(at+4),bits=b.readUInt16LE(at+14);rate=b.readUInt32LE(at+8);align=b.readUInt16LE(at+12);if(![1,3].includes(codec)||channels<1||channels>2||hz<8000||hz>192000||![8,16,24,32].includes(bits)||align!==channels*bits/8||rate!==hz*align)throw Error('INVALID_WAV');format=true;}
  if(k==='data')length+=n;p=at+n+n%2;
 }
 if(!format||!length||length%align||p!==b.length)throw Error('INVALID_WAV');return length/rate;
}
export function splitTalentFolder(folder){const at=folder.indexOf('-');return at<0?{name:folder,outfit:'衣服 1'}:{name:folder.slice(0,at),outfit:folder.slice(at+1)};}

/** Read-only preflight and import share exactly the same local media validation. */
export async function importLibrary(api,{productRoot,talentRoot,talentMapFile,dryRun=true}){
 productRoot=resolve(productRoot);talentRoot=resolve(talentRoot);
 const report={dryRun,created:[],uploaded:[],skipped:[],issues:[],checked:[]},metadata=new Map();
 const issue=(kind,subject,detail)=>report.issues.push({kind,subject,detail});
 const source=await api('GET','/api/library/import-source'),products=(await api('GET','/api/library/products')).items,talents=(await api('GET','/api/library/talents')).items;
 const safe=async(subject,fn)=>{try{return await fn();}catch(e){issue('operation_failed',subject,/^[A-Z_]+$/.test(e.code??'')?e.code:'LOCAL_OR_API_ERROR');return null;}};
 const productDirs=(await readdir(productRoot,{withFileTypes:true})).filter(d=>d.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name));
 const talentDirs=(await readdir(talentRoot,{withFileTypes:true})).filter(d=>d.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name));
 const productFiles=await files(productRoot),talentFiles=await files(talentRoot);
 for(const path of [...productFiles,...talentFiles].filter(p=>imageExt.test(p)||/\.wav$/i.test(p))){
  const subject=basename(dirname(path))+'/'+basename(path);
  try{
   const data=await readFile(path),type=mime(path);let meta;
   if(type==='audio/wav'){const seconds=wavDuration(data);if(data.length>10*1024*1024||seconds<5||seconds>30)throw Error('VOICE_RANGE');meta={mime:type,bytes:data.length,seconds,hash:createHash('sha256').update(data).digest('hex')};}
   else{const m=await sharp(data,{limitInputPixels:40_000_000,failOn:'warning'}).metadata();if(!data.length||data.length>20*1024*1024||!m.width||!m.height||m.width>12000||m.height>12000||(m.pages??1)>1||m.format!==({'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'})[type])throw Error('INVALID_IMAGE');await sharp(data,{limitInputPixels:40_000_000,failOn:'warning'}).rotate().resize({width:240}).jpeg().toBuffer();meta={mime:type,bytes:data.length,width:m.width,height:m.height};}
   metadata.set(path,meta);const {hash,...publicMeta}=meta;report.checked.push({file:subject,...publicMeta});
  }catch(e){issue('invalid_media',subject,e.message==='VOICE_RANGE'?'声音必须为 5–30 秒，且不超过 10 MB':'文件格式、大小、尺寸或内容不合要求');}
 }
 async function upload(path,prepare,ready,extra={}){
  const meta=metadata.get(path);if(!meta)return false;
  const {hash,...body}=meta;
  if(!dryRun){const grant=await api('POST',prepare,{...body,...extra}),data=await readFile(path);const response=await fetch(grant.url,{method:'PUT',headers:grant.headers,body:data,redirect:'error',signal:AbortSignal.timeout(60000)}).catch(()=>null);if(!response?.ok)throw Error('UPLOAD_FAILED');await api('POST',typeof ready==='function'?ready(grant):ready,{uploadId:grant.uploadId});}
  report.uploaded.push({file:basename(dirname(path))+'/'+basename(path),...extra,planned:dryRun});return true;
 }
 const productNames=new Set(productDirs.filter(d=>productFiles.some(p=>dirname(p)===join(productRoot,d.name)&&imageExt.test(p)&&['正面','背面','产品细节','细节'].includes(basename(p,extname(p))))).map(d=>d.name));
 for(const dir of productDirs)await safe('产品:'+dir.name,async()=>{
  const all=productFiles.filter(p=>dirname(p)===join(productRoot,dir.name)&&imageExt.test(p)),byName=n=>all.filter(p=>basename(p,extname(p))===n);
  if(!productNames.has(dir.name)){report.skipped.push({type:'product_folder',name:dir.name,reason:'三种产品图都没有，跳过'});return;}
  let p=products.find(p=>p.name===dir.name);const aliases=[];
  for(const row of source.aliases.filter(a=>a.product===dir.name)){
   if(new Set(source.aliases.filter(a=>a.alias===row.alias).map(a=>a.product)).size>1||productNames.has(row.alias)&&row.alias!==dir.name||products.some(p=>p.name!==dir.name&&(p.name===row.alias||p.aliases.includes(row.alias)))){issue('alias_conflict',row.alias,row.product);continue;}aliases.push(row.alias);
  }
  if(!p){p=dryRun?{id:'dry-product-'+products.length,name:dir.name,images:[],aliases}:await api('POST','/api/library/products',{name:dir.name,aliases:[...new Set(aliases)]});products.push(p);report.created.push({type:'product',name:dir.name});}
  else{report.skipped.push({type:'product',name:dir.name});const merged=[...new Set([...p.aliases,...aliases])];if(!dryRun&&merged.length!==p.aliases.length)await api('PATCH','/api/library/products/'+p.id,{aliases:merged});}
  for(const [kind,n] of [['front','正面'],['back','背面'],['detail',byName('产品细节').length?'产品细节':'细节']]){
   if(p.images.some(i=>i.kind===kind&&i.status==='approved')){report.skipped.push({type:'product_image',name:dir.name,kind});continue;}
   const candidates=byName(n);if(candidates.length!==1){issue(candidates.length?'ambiguous_image':'missing_image',dir.name,kind);continue;}
   await upload(candidates[0],`/api/library/products/${p.id}/images`,g=>`/api/library/images/${g.id}/ready`,{kind});
  }
 });
 const mapping=talentMapFile?JSON.parse(await readFile(talentMapFile,'utf8')):{},folders=[];
 for(const dir of talentDirs){const profile=splitTalentFolder(dir.name),all=talentFiles.filter(p=>dirname(p)===join(talentRoot,dir.name)),images=all.filter(p=>imageExt.test(p));
  if(!profile.name.trim()||!profile.outfit.trim()){issue('invalid_folder',dir.name,'达人名和衣服名不能为空');continue;}
  if(images.length!==1){issue('outfit_image_count',dir.name,images.length+' 张图，'+(images.length?'留一张再导':'放一张再导'));}
  folders.push({...profile,folder:dir.name,image:images.length===1?images[0]:null,wavs:all.filter(p=>/\.wav$/i.test(p)),accounts:[]});
 }
 const normalize=p=>p.replaceAll('\\','/').toLowerCase();
 const findAsset=value=>{if(!value)return null;const n=normalize(value),exact=talentFiles.filter(p=>normalize(p)===n||('/'+n).endsWith('/'+normalize(basename(dirname(p))+'/'+basename(p))));if(exact.length===1)return exact[0];const matches=talentFiles.filter(p=>normalize(basename(p))===n.split('/').pop());return matches.length===1?matches[0]:null;};
 for(const [accountId,entry] of Object.entries(mapping)){
  if(!entry?.name){issue('unmapped_account',accountId,'没有达人');continue;}
  const image=findAsset(entry.image),folder=folders.find(f=>f.image===image&&image);
  if(!folder){issue('missing_talent_image',accountId,entry.name);continue;}
  folder.accounts.push({accountId,wav:findAsset(entry.wav)});
 }
 for(const talentName of [...new Set(folders.map(f=>f.name))])await safe('达人:'+talentName,async()=>{
  const rows=folders.filter(f=>f.name===talentName),usable=rows.filter(f=>f.image&&metadata.has(f.image));if(!usable.length){report.skipped.push({type:'talent',name:talentName,reason:'没有可导入的衣服图'});return;}
  if(talentName==='AI')issue('talent_name',talentName,'达人名 AI，导完可在页面改名');
  let t=talents.find(t=>t.name===talentName);if(!t){t=dryRun?{id:'dry-talent-'+talents.length,name:talentName,outfits:[],voice:null}:await api('POST','/api/library/talents',{name:talentName});talents.push(t);report.created.push({type:'talent',name:talentName});}else report.skipped.push({type:'talent',name:talentName});
  const voices=new Map();for(const path of rows.flatMap(f=>f.wavs)){const m=metadata.get(path);if(m&&!voices.has(m.hash))voices.set(m.hash,path);}
  if(!t.voice){const mapped=rows.flatMap(f=>f.accounts).map(a=>a.wav).find(p=>p&&metadata.has(p)&&voices.has(metadata.get(p).hash)),chosen=mapped||voices.values().next().value;
   if(chosen){if(voices.size>1)issue('voice_choice',talentName,'用了 '+basename(dirname(chosen))+'/'+basename(chosen)+(mapped?'（账号映射）':'（文件夹排序第一条）'));await upload(chosen,`/api/library/talents/${t.id}/voice`,`/api/library/talents/${t.id}/voice/ready`);}else issue('missing_voice',talentName,'没有有效的 5–30 秒 WAV');
  }else report.skipped.push({type:'voice',name:talentName});
  const imported=[];
  for(const row of usable){let o=t.outfits.find(o=>o.name===row.outfit);if(!o){o=dryRun?{id:'dry-outfit-'+t.outfits.length,name:row.outfit}:await api('POST',`/api/library/talents/${t.id}/outfits`,{name:row.outfit});t.outfits.push(o);report.created.push({type:'outfit',name:talentName,outfit:row.outfit});}
   if(!o.url)await upload(row.image,`/api/library/outfits/${o.id}/image`,`/api/library/outfits/${o.id}/ready`);else report.skipped.push({type:'outfit_image',name:talentName,outfit:row.outfit});
   imported.push({row,o});
   for(const a of row.accounts){const account=source.accounts.find(x=>x.id===a.accountId);if(!account){issue('unknown_account',a.accountId,talentName);continue;}if(account.talentId){if(account.talentId!==t.id||account.outfitId&&account.outfitId!==o.id)issue('account_conflict',account.id,talentName);else report.skipped.push({type:'account_mapping',id:account.id});continue;}if(!dryRun)await api('POST','/api/library/account-talents',{accountIds:[account.id],talentId:t.id,outfitId:o.id});}
  }
  if(!t.defaultOutfitId){const chosen=imported.find(x=>x.row.accounts.some(a=>source.accounts.some(s=>s.id===a.accountId&&(!s.talentId||s.talentId===t.id))))||imported[0];if(chosen){if(!dryRun)await api('PATCH',`/api/library/talents/${t.id}`,{defaultOutfitId:chosen.o.id});t.defaultOutfitId=chosen.o.id;}}
 });
 return report;
}

function prompt(text,hidden=false){
 if(!hidden){const r=createInterface({input:process.stdin,output:process.stdout});return new Promise(resolve=>r.question(text,a=>{r.close();resolve(a);}));}
 if(!process.stdin.isTTY)throw Error('密码只能由用户在终端隐藏输入');
 return new Promise((resolve,reject)=>{let value='';process.stdout.write(text);emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();const done=()=>{process.stdin.off('keypress',handler);process.stdin.setRawMode(false);process.stdin.pause();process.stdout.write('\n');};const handler=(s,key)=>{if(key?.ctrl&&key.name==='c'){done();reject(Error('用户取消'));}else if(key?.name==='return'){done();resolve(value);value='';}else if(key?.name==='backspace')value=value.slice(0,-1);else if(s&&!key?.ctrl)value+=s;};process.stdin.on('keypress',handler);});
}
export async function main(args=process.argv.slice(2)){
 const opts={};for(let i=0;i<args.length;i++){if(args[i]==='--apply'){opts.apply=true;continue;}if(!args[i].startsWith('--')||!args[i+1])throw Error('参数错误');opts[args[i].slice(2)]=args[++i];}
 if(!opts.server||!opts.report)throw Error('必须提供 --server 和 --report；默认只预演，--apply 才上传');
 const origin=new URL(opts.server);if(origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash||origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))throw Error('服务器必须为 HTTPS 根地址或本机测试地址');
 let phone='',password='';const api=createLibraryClient(origin);
 try{phone=await prompt('管理员手机号：');password=await prompt('管理员密码（隐藏输入）：',true);const login=await api('POST','/api/auth/login',{phone,password});phone='';password='';if(login.user.role!=='admin')throw Error('请使用管理员账号');
  const report=await importLibrary(api,{productRoot:resolve(opts.products||'Z:/示例盘/CHX/产品'),talentRoot:resolve(opts.talents||'Z:/示例盘/CHX/新角色库'),talentMapFile:resolve(opts.map||'D:/好麦出片/调度/talents.private.json'),dryRun:!opts.apply});await mkdir(dirname(resolve(opts.report)),{recursive:true});await writeFile(opts.report,JSON.stringify(report,null,2),'utf8');process.stdout.write(`已完成${report.dryRun?'预演':'导入'}：新建 ${report.created.length}，上传 ${report.uploaded.length}，问题 ${report.issues.length}。报告：${resolve(opts.report)}\n`);
 }finally{phone='';password='';await api.close();}
}
export function createLibraryClient(origin,fetcher=fetch){
 let cookie='',csrf='';
 const api=async(method,path,body)=>{const r=await fetcher(new URL(path,origin),{method,headers:{'content-type':'application/json','x-haomai-request':'web',...(cookie?{cookie,'x-haomai-csrf':csrf}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(60000)}).catch(()=>null);if(!r)throw Error('网络请求中断');const result=await r.json();if(!r.ok){const e=Error('接口失败');e.code=result.code;throw e;}if(path==='/api/auth/login'){cookie=(r.headers.getSetCookie?.()||[]).map(v=>v.split(';')[0]).join('; ');csrf=result.csrfToken;}return result;};
 api.close=async()=>{if(cookie)await api('POST','/api/auth/logout',{}).catch(()=>{});cookie='';csrf='';};return api;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{process.stderr.write('导入已停止。'+(/^[A-Z_]+$/.test(e.code??'')?e.code:'请核对参数、管理员登录、素材与报告目录。')+'\n');process.exitCode=1;});
