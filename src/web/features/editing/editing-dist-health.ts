import type {EditingCheckItem,EditingHealth} from '../../../shared/editing/editing-dist-ui';

export const checkLabels={tools:'必备工具',disk:'硬盘',share:'到共享盘',
  codex:'Codex',internet:'外网',material:'素材',queue:'领活'};
export const checkStatus={ok:'行',warn:'要留意',bad:'不行'};

export const shanghaiTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const shanghaiDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
export function checkedWhen(at:string|number){
  const date=new Date(at);
  if(!Number.isFinite(+date))return '时间未知';
  return (shanghaiDate.format(date)===shanghaiDate.format(Date.now())?'今天':shanghaiDate.format(date).slice(5))+' '+shanghaiTime.format(date);
}
export function gigabytes(bytes:number){return (bytes/2**30).toFixed(1).replace(/\.0$/,'')+'G';}
const diskFix='8 个窗口每天要往 C 盘多写约 5G 对话记录，两天多就满，满了窗口会停。先清一下 C 盘，留出 30G 以上。';
const networkFix='网线只跑到 100M，每条要慢三倍（24 分钟变 74 分钟）。换一根网线，或者插到交换机别的口，再查一遍。';

export const setupMissingText='好麦还没收到本组设置';
export const setupMissingQueueFix='组长在本页“本组设置”保存；保存过的，等 1 分钟再查一遍';
export const setupMissingCheckFix='收到本组设置以后才能查这一项';
export function isSetupMissing(health:EditingHealth){
  const queue=health.items.find(item=>item.key==='queue');
  const path=queue?.value.path;
  return queue?.value.configMissing===true||(typeof path==='string'&&path.startsWith('没读到当前组的剪辑配置'));
}

const failedFixes=new Map([
  ['jianyingCache','装剪映专业版，打开一次再查'],
  ...['node','node 版本','ffmpeg','ffmpeg 版本','ffprobe','ffprobe 版本'].map(name=>[name,'回好麦点再查一遍，还不行截图找管理员'] as const),
  ...['素材库','网络素材库'].map(name=>[name,'这个共享盘路径本机打不开，检查共享盘能不能打开'] as const),
  ...['产品对照表','产品对照表格式'].map(name=>[name,'对照表文件打不开或格式不对'] as const),
]);
export function checkFailedDetails({key,value}:EditingCheckItem){
  if(!['tools','material','queue','share'].includes(key)||!Array.isArray(value.failed))return [];
  return value.failed.slice(0,10).flatMap(row=>{
    if(typeof row?.name!=='string'||!row.name||typeof row.text!=='string')return [];
    const fix=failedFixes.get(row.name);
    return [row.name+(row.text?'：'+row.text:'')+(fix?'。'+fix:'')];
  });
}

export function checkCopy(item:EditingCheckItem,current:string|null,next:string|null,fresh:boolean,group='本组'){
  const {key,status,value}=item;
  const number=(key:string)=>typeof value[key]==='number'?value[key] as number:null;
  const string=(key:string)=>typeof value[key]==='string'?value[key] as string:null;
  const unavailable=status==='bad';
  const disk=(drive:string,free:number|null,low:boolean)=>free===null?drive+' 盘没读到':drive+' 盘'+(low?'只剩 ':'还剩 ')+free+'G';
  switch(key){
    case 'tools':return {result:current?'剪辑包 '+current:'还没装好',detail:!unavailable?(fresh?'刚装好':next?'有新版 '+next:'已是最新'):null,
      fix:'回到好麦，点“再查一遍”。工具还没装好时，等进度走完再查。'};
    case 'disk':{
      const c=number('cFreeGB'),pack=number('packFreeGB'),drive=(string('packDrive')||'工具所在').replace(/:$/,'');
      const lowC=value.cStatus==='warn'||value.cStatus==='bad'||(c!==null&&c<30);
      return {result:lowC?disk('C',c,true):disk(drive,pack,pack!==null&&pack<20),
        detail:lowC?disk(drive,pack,pack!==null&&pack<20):disk('C',c,false),
        fix:lowC?diskFix:'清一下工具所在盘，留出 20G 以上，再查一遍。'};
    }
    case 'share':{
      const delivery=string('deliveryPath'),queues=string('configuredQueues');
      if(unavailable&&delivery&&queues!==null){
        const sender=value.deliveryApp==='好麦工作台'?'好麦工作台':'旧好麦';
        const queueText=queues?group+'配置的队列是 '+queues+'。':group+'还没配置队列。';
        const addPath='在网站打开“'+group+'”的设置，把这个交剪辑路径加进队列';
        return {result:'交剪辑路径和'+group+'队列对不上',detail:sender+'交到 '+delivery+'。'+queueText,
          fix:queues?addPath+'，或者让'+sender+'改交到上面已有的队列。':addPath+'，再查一遍。'};
      }
      const speed=number('speedMbps');
      return {result:unavailable?'连不上共享盘':speed===null?'没读到网速':speed+'M',
        detail:speed===1000?'千兆':speed===100?'只有百兆':null,
        fix:speed===100&&!unavailable?networkFix:'确认网线和共享盘连上了，再查一遍。'};
    }
    case 'codex':return {result:unavailable?'没登录':'登录了',detail:unavailable?null:'本组的账号',
      fix:'打开 Codex，用本组自己的账号登录，再点“再查一遍”。'};
    case 'internet':return {result:unavailable?'连不上 Codex':'通的',detail:unavailable?null:'连得上 Codex',
      fix:'检查这台电脑的外网连接，能打开 Codex 后再查一遍。'};
    case 'material':{
      const count=number('productCount');
      return {result:unavailable?'读不到素材':count===null?'读得到':'读得到 · '+count+' 个产品',detail:string('path'),
        fix:'打开共享盘的产品素材目录，确认本组能读，再查一遍。'};
    }
    case 'queue':{
      const busy=number('busyCount'),waiting=number('waitingCount');
      const counts=[busy?busy+' 条在剪':null,waiting===null?null:waiting+' 条在等'].filter(Boolean).join(' · ');
      return {result:unavailable?'读不到领活队列':counts||'读得到',detail:string('path'),
        fix:'打开共享盘的剪辑协作目录，确认本组能读，再查一遍。'};
    }
  }
}
