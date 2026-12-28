import {useCompanyHeader} from '../../hooks/company-header-context';
import {useEffect,useRef,useState} from 'react';
import {api,copyText} from '../../utils/api';
import {goPage} from '../../hooks/video-read';
import {memberNav} from '../../utils/navigation';
import {TopNav} from '../../components/TopNav';
import type {CurrentUser} from '../../../shared/schema';
import {editingChecks,editingHealthSchema,editingPacks,type EditingHealth,type EditingRelease} from '../../../shared/editing/editing-dist-ui';
import {editingBridge,supportsEditingPage,type EditingState,type EditingInstall,type EditingPack,type EditingPrompts} from '../../utils/editing-dist-bridge';
import {checkCopy,checkFailedDetails,checkedWhen,checkLabels,checkStatus,gigabytes,isSetupMissing,
  setupMissingCheckFix,setupMissingQueueFix,setupMissingText,shanghaiDate} from '../../utils/editing-dist-health';
import {EditingDialog,type EditingConfirmation} from './EditingDialog';
import {EditingSetupPanel,loadSetup} from './EditingSetup';
import type {EditingSetup,EditingSetupSaved} from '../../../shared/editing/editing-setup';
import '../../styles/workspace/editing-dist.css';

const base='/editing/dist';
const oldHost='这台好麦版本太老，先更新好麦';
const wait=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(signal.reason);};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
});
const runInOrder=()=>!matchMedia('(prefers-reduced-motion: reduce)').matches;
type LastCheck=Pick<EditingHealth,'at'>;
const checkKey=(id:string)=>'haomai.editing.lastCheck.'+id;
const setupSyncWait=120_000,setupSyncMargin=3_000;
const setupWaitText='好麦正在收本组设置…',setupTimeoutText='这台好麦还没用上新设置';
type PendingSetup={savedAt:number;version?:number;deadline?:number};
function readPendingSetup(key:string):PendingSetup|undefined{
  try{
    const stored=JSON.parse(sessionStorage.getItem(key)??'null');
    if(typeof stored==='number'&&stored>0&&stored<=Date.now()&&Date.now()-stored<setupSyncWait)
      return {savedAt:stored,deadline:stored+setupSyncWait};
    if(stored?.savedAt>0&&stored.savedAt<=Date.now())return stored;
  }catch{/* No usable saved state. */}
}
function hasAppliedSetup(state:EditingState|undefined,groupId:string|null|undefined,pending:PendingSetup){
  if(!state?.enabled)return false;
  if('appliedConfig' in state)return !!state.appliedConfig&&state.appliedConfig.groupId===groupId&&
    pending.version!==undefined&&state.appliedConfig.version>=pending.version;
  return !!state.lastSyncAt&&Date.parse(state.lastSyncAt)>=pending.savedAt+setupSyncMargin;
}
function readLastCheck(id:string):LastCheck|undefined{
  try{
    const saved=JSON.parse(sessionStorage.getItem(checkKey(id))??'null') as LastCheck|null;
    return saved&&(typeof saved.at==='string'||typeof saved.at==='number')&&Number.isFinite(+new Date(saved.at))?{at:saved.at}:undefined;
  }catch{return undefined;}
}
type PackList=Partial<Record<EditingPack,{version:string;bytes:number}>>;
const errorText=(err:unknown,fallback:string)=>err instanceof Error?err.message:fallback;
const menuPacks=['app','asr'] as const;
const packLabels={app:'剪辑包',asr:'听写模型（ASR）'};
type VersionActivity={busyCount:number;releases?:EditingRelease[]};

function versionChoices(state:EditingState|undefined,pack:EditingPack){
  const current=state?.versions[pack]??null,previous=state?.previousVersions[pack]??null,target=state?.targetVersions[pack]??null;
  const pending=state?.pendingSwitch?.pack===pack?state.pendingSwitch:null;
  const next=target&&target!==current&&target!==previous?target:null;
  const versions=[...new Set([next,current,previous,pending?.to].filter((v):v is string=>!!v))];
  return {current,previous,pending,next,versions};
}
const phaseLabels={download:'下载',verify:'核对文件',place:'放进 Codex'} as const;
const phases=['download','verify','place'] as const;

function Installing({install}:{install:EditingInstall}){
  const phase=install.phase?phases.indexOf(install.phase):-1;
  const proportion=install.totalBytes>0?Math.max(0,Math.min(1,install.doneBytes/install.totalBytes)):0;
  return <div className="ck inst"><i className="mk spin" aria-hidden="true"/><span className="k">必备工具</span>
    <div className="v"><span>{install.phase==='download'?('下载 '+gigabytes(install.doneBytes)+' / '+gigabytes(install.totalBytes)):
      install.phase?phaseLabels[install.phase]+'…':'正在准备下载…'}</span>
      <span className="prog" role="progressbar" aria-label="安装进度" aria-valuenow={Math.round(proportion*100)}><i style={{transform:'scaleX('+proportion+')'}}/></span>
      <span className="phs">{phases.map((name,i)=><em key={name} className={i<phase?'d':i===phase?'c':''}>{phaseLabels[name]}</em>)}</span>
    </div></div>;
}

export function EditingPage({user,theme}:{user:CurrentUser;theme:string}){
  const host=editingBridge(),group=user.groupName||'本组';
  const [state,setState]=useState<EditingState>(),[old,setOld]=useState(false);
  const [health,setHealth]=useState<EditingHealth>(),[shown,setShown]=useState(0);
  const [lastHealth,setLastHealth]=useState(()=>readLastCheck(user.id));
  const [running,setRunning]=useState<'install'|'setup'|'check'|null>(null),[fresh,setFresh]=useState(false);
  const [windows,setWindows]=useState<EditingPrompts['windows']>([]),[copied,setCopied]=useState<number[]>([]),[pick,setPick]=useState<number|null>(null),[pre,setPre]=useState(false);
  const [hub,setHub]=useState(''),[hubPre,setHubPre]=useState(false);
  const [copying,setCopying]=useState(false),[toast,setToast]=useState(''),[error,setError]=useState('');
  const [versionOpen,setVersionOpen]=useState(false),[switching,setSwitching]=useState(false),[activity,setActivity]=useState<VersionActivity>();
  const [confirmation,setConfirmation]=useState<EditingConfirmation>(),[preparing,setPreparing]=useState(false);
  const canSetup=user.role!=='member'&&!!user.groupId;
  const [setup,setSetup]=useState<EditingSetup|null>(),[setupOpen,setSetupOpen]=useState(false);
  const [setupRetry,setSetupRetry]=useState(0);
  const setupSavedKey='haomai.editing.setupSavedAt.'+user.id+'.'+user.groupId;
  const [pendingSetup,setPendingSetup]=useState(()=>canSetup?readPendingSetup(setupSavedKey):undefined);
  const [setupTimedOut,setSetupTimedOut]=useState(false);
  const [setupSaving,setSetupSaving]=useState(false);
  const [setupExit,setSetupExit]=useState<EditingSetup>(),[setupIntro,setSetupIntro]=useState(false);
  const [setupFlash,setSetupFlash]=useState(false),[setupChanged,setSetupChanged]=useState(false);
  const setupRevision=useRef(0);
  const active=useRef<AbortController|null>(null);
  const menu=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const choices=menuPacks.map(pack=>({pack,...versionChoices(state,pack)}));
  const [{current,next}]=choices;
  const pending=state?.pendingSwitch??null;
  const query=new URLSearchParams(choices.flatMap(({pack,versions})=>versions.map(version=>['release',pack+':'+version])));
  const activityUrl=base+'/activity?'+query;
  const loadError='没读到这台电脑的剪辑状态，稍后重试。';
  useEffect(()=>{
    if(!host||typeof host.getState!=='function'){setOld(true);return;}
    let disposed=false;
    const fetchState=()=>void host.getState().then(value=>{
      if(disposed)return;
      if(!supportsEditingPage(host,value)){setOld(true);return;}
      if(!active.current){setState(value);setError(current=>current===loadError?'':current);}
      setOld(false);
    }).catch(()=>{if(!disposed&&!active.current)setError(loadError);});
    fetchState();
    const timer=window.setInterval(fetchState,2000);
    return ()=>{disposed=true;clearInterval(timer);active.current?.abort();};
  },[host]);
  useEffect(()=>{
    if(!canSetup||!user.groupId)return;
    const request=new AbortController();
    void loadSetup(user.groupId,request.signal).then(value=>{
      if(request.signal.aborted)return;
      setSetup(value);
    }).catch(()=>{if(!request.signal.aborted)setSetup(null);});
    return ()=>request.abort();
  },[canSetup,user.groupId,setupRetry]);
  const setupSynced=!!pendingSetup&&hasAppliedSetup(state,user.groupId,pendingSetup);
  const waitingForSetup=!!state?.enabled&&!!pendingSetup&&!setupSynced;
  const retryText=waitingForSetup&&!setupTimedOut?setupWaitText:'再查一遍';
  function rememberSetup(next:PendingSetup){
    setPendingSetup(next);setSetupTimedOut(false);
    try{sessionStorage.setItem(setupSavedKey,JSON.stringify(next));}catch{/* Keep waiting on this page. */}
  }
  useEffect(()=>{
    if(!pendingSetup)return;
    if(setupSynced){
      setPendingSetup(undefined);setSetupTimedOut(false);
      try{sessionStorage.removeItem(setupSavedKey);}catch{/* The current page has confirmed the version. */}
      return;
    }
    if(!waitingForSetup)return;
    if(!pendingSetup.deadline){rememberSetup({...pendingSetup,deadline:Date.now()+setupSyncWait});return;}
    const timer=setTimeout(()=>setSetupTimedOut(true),Math.max(0,pendingSetup.deadline-Date.now()));
    return ()=>clearTimeout(timer);
  },[pendingSetup,setupSavedKey,setupSynced,waitingForSetup]);
  function setupSaved(value:EditingSetupSaved){
    const savedAt=Date.now();
    rememberSetup({savedAt,version:value.configVersion,deadline:state?.enabled?savedAt+setupSyncWait:undefined});
    setupRevision.current++;
    setHealth(current=>current&&isSetupMissing(current)?current:undefined);
    setWindows([]);setCopied([]);setPick(null);setPre(false);setHub('');setHubPre(false);
    if(!setup?.configured){
      setSetupExit(value);
      return;
    }
    setSetup(value);setSetupOpen(false);setSetupSaving(false);
    setSetupChanged(true);setSetupFlash(true);
    setToast(state?.enabled?'已保存 · 约 1 分钟后好麦收到，再点“开工前查一遍”出新的开工语'+
      (setup.maxWindows!==value.maxWindows?'（'+value.maxWindows+' 份）':''):'已保存 · 把这台设成剪辑电脑后，好麦会收本组设置');
  }
  useEffect(()=>{
    if(!setupExit)return;
    const finish=()=>{
      setSetup(setupExit);setSetupExit(undefined);setSetupSaving(false);
      setSetupIntro(true);setSetupFlash(true);
      setToast(state?.enabled?'保存好了 · 好麦正在收本组设置':'已保存 · 把这台设成剪辑电脑后，好麦会收本组设置');
      window.scrollTo({top:0,behavior:'instant'});
    };
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches){finish();return;}
    const timer=window.setTimeout(finish,320);
    return ()=>clearTimeout(timer);
  },[setupExit]);
  useEffect(()=>{
    if(!toast)return;
    const timer=setTimeout(()=>setToast(''),4500);
    return ()=>clearTimeout(timer);
  },[toast]);
  useEffect(()=>{
    if(!versionOpen)return;
    const request=new AbortController();
    void api<VersionActivity>(activityUrl,{signal:request.signal}).then(value=>{
      if(!request.signal.aborted)setActivity(value);
    }).catch(()=>{});
    return ()=>request.abort();
  },[versionOpen,activityUrl]);
  useEffect(()=>{
    if(!versionOpen)return;
    const outside=(event:PointerEvent)=>{
      const target=event.target as Node;
      if(!menu.current?.contains(target)&&!trigger.current?.contains(target))setVersionOpen(false);
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setVersionOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[versionOpen]);

  async function run(initial:EditingState,packs?:PackList){
    if(!host||active.current)return;
    const controller=new AbortController(),{signal}=controller;
    const revision=setupRevision.current;
    active.current=controller;
    setSetupIntro(false);
    setError('');setHealth(undefined);setShown(0);setWindows([]);setCopied([]);setPick(null);setPre(false);setHub('');setHubPre(false);setFresh(false);
    let value=initial;
    try{
      const needsInstall=!value.enabled||!value.versions.app||!!value.install.phase;
      setRunning(needsInstall?'install':'check');
      const started=Date.now();
      if(!value.enabled)value=await host.setEnabled({enabled:true});
      signal.throwIfAborted();
      if(!supportsEditingPage(host,value)){setOld(true);return;}
      setState(value);
      if(needsInstall){
        const ready=()=>value.enabled&&!!value.versions.app&&!value.install.phase&&editingPacks.every(pack=>
          !packs?.[pack]||packs[pack]?.version===value.versions[pack]);
        while(!ready()){
          if(value.lastError&&Date.parse(value.lastError.at)>=started)throw new Error(value.lastError.message);
          if(Date.now()-started>30*60_000)throw new Error('工具还在安装，等装好后再点“开工前查一遍”。');
          await wait(700,signal);
          value=await host.getState();
          signal.throwIfAborted();
          if(!supportsEditingPage(host,value)){setOld(true);return;}
          setState(value);
        }
        setFresh(!initial.versions.app);
      }
      if(pendingSetup&&!hasAppliedSetup(value,user.groupId,pendingSetup)){
        setRunning('setup');
        const deadline=Date.now()+setupSyncWait;
        rememberSetup({...pendingSetup,deadline});
        while(!hasAppliedSetup(value,user.groupId,pendingSetup)){
          if(Date.now()>=deadline){setSetupTimedOut(true);return;}
          await wait(700,signal);
          value=await host.getState();
          signal.throwIfAborted();
          if(!supportsEditingPage(host,value)){setOld(true);return;}
          setState(value);
        }
      }
      setRunning('check');
      const parsed=editingHealthSchema.safeParse(await host.check());
      signal.throwIfAborted();
      if(revision!==setupRevision.current)return;
      if(!parsed.success){setOld(true);return;}
      const result=parsed.data;
      setHealth(result);
      const missing=isSetupMissing(result);
      if(missing&&canSetup)setSetupOpen(true);
      const promptJob=missing||result.items.some(item=>item.status==='bad')?Promise.resolve(null):
        host.getPrompts().then(prompts=>({prompts}),cause=>({cause}));
      if(runInOrder()){
        for(let i=1;i<=editingChecks.length;i++){
          signal.throwIfAborted();setShown(i);
          await wait(130,signal);
        }
      }else setShown(editingChecks.length);
      const job=await promptJob;
      signal.throwIfAborted();
      if(revision!==setupRevision.current)return;
      if(job&&'prompts' in job){
        const prompts=job.prompts?.windows;
        if(!Array.isArray(prompts)||prompts.some(p=>!p?.name||typeof p.text!=='string')){setOld(true);return;}
        setWindows(prompts);
        // 中枢开工语由宿主按“开工语模板_中枢.txt”填好；老宿主没有这项就不显示。
        const hubText=job.prompts?.hub;
        setHub(typeof hubText==='string'?hubText.trim():'');
        if(!prompts.length)setError('这个组还没有开工语，请找组长确认组配置。');
      }else if(job&&'cause' in job)setError(errorText(job.cause,'没读到开工语，请再查一遍。'));
      const last={at:result.at};
      setLastHealth(last);
      setSetupChanged(false);
      try{sessionStorage.setItem(checkKey(user.id),JSON.stringify(last));}catch{/* The current check stays visible. */}
    }catch(err){
      if(!signal.aborted)setError(errorText(err,'没查完，请再查一遍。'));
    }finally{
      if(!signal.aborted)setRunning(null);
      if(active.current===controller)active.current=null;
    }
  }

  async function start(){
    if(!state||preparing||active.current||setupSaving||waitingForSetup||(canSetup&&!setup?.configured))return;
    if(state.enabled&&(state.versions.app||state.targetVersions.app||state.install.phase)){await run(state);return;}
    setPreparing(true);setError('');
    try{
      const {packs}=await api<{packs:PackList}>(base+'/state');
      if(state.enabled){
        if(!packs.app)throw new Error('请管理员先给本组分配剪辑包');
        await run(state,packs);return;
      }
      if(!packs.app)throw new Error('本组还没有可安装的剪辑包，请找组长确认。');
      const bytes=Object.values(packs).reduce((total,pack)=>total+pack.bytes,0);
      setConfirmation({title:'把这台设成'+group+'的剪辑电脑？',message:'会下载 '+gigabytes(bytes)+' 工具。',
        yes:'设成剪辑电脑',apply:()=>run(state,packs)});
    }catch(err){setError(errorText(err,'没读到工具大小，请再试一次。'));}
    finally{setPreparing(false);}
  }

  async function changeVersion(pack:EditingPack,version?:string){
    if(!host||switching)return;
    setSwitching(true);setError('');
    try{
      const value=version?await host.switchVersion({pack,version}):await host.cancelSwitch({pack});
      if(!supportsEditingPage(host,value)){setOld(true);return;}
      setState(value);
    }catch(err){setError(errorText(err,'版本操作没完成，请再试一次。'));}
    finally{setSwitching(false);}
  }

  // 好麦里 navigator.clipboard 写入会被权限拦下，统一走 copyText（失败时退回 execCommand）。
  const done=windows.length>0&&windows.every((_,i)=>copied.includes(i));
  const nextPrompt=windows.findIndex((_,i)=>!copied.includes(i));
  const restart=done&&pick===null;
  const promptIndex=pick??(done?0:nextPrompt);
  const prompt=windows[promptIndex];
  async function copy(){
    if(!prompt||copying)return;
    setCopying(true);
    try{
      await copyText(prompt.text);
      setCopied(restart?[promptIndex]:copied.includes(promptIndex)?copied:[...copied,promptIndex]);
      setPick(null);
      setToast('已复制'+prompt.name+'的开工语 · 去 Codex 新开一个对话，粘贴发出去');
    }catch{setError('没能复制开工语，可以打开“看全文”手动复制。');}
    finally{setCopying(false);}
  }
  async function copyHub(){
    if(!hub||copying)return;
    setCopying(true);
    try{
      await copyText(hub);
      setToast('已复制中枢开工语 · 去 Codex 新开一个对话，粘贴发出去');
    }catch{setError('没能复制中枢开工语，可以打开“看全文”手动复制。');}
    finally{setCopying(false);}
  }

  const paused=state?.paused?.source==='server';
  const busy=pending?.busyCount??state?.busyCount??activity?.busyCount;
  const failed=health?.items.filter(item=>item.status==='bad')??[];
  const configMissing=!!health&&isSetupMissing(health);
  const checkFailed=configMissing||failed.length>0;
  const warned=health?.items.filter(item=>item.status==='warn').length??0;
  const installed=!!state?.enabled&&!!current;
  const firstSetup=canSetup&&setup?.configured===false;
  const setupLoading=canSetup&&setup===undefined;
  const renderRow=(key:typeof editingChecks[number],index:number)=>{
    const item=health?.items[index];
    if(running==='check'&&index===shown)return <div className="ck" key={key}><i className="mk spin" aria-hidden="true"/>
      <span className="k">{checkLabels[key]}</span><span className="v mut">正在查…</span></div>;
    if(!item||(running==='check'&&index>shown))return null;
    const {result,detail,fix}=checkCopy(item,current,next,fresh,group);
    const setupFix=configMissing&&(key==='queue'?setupMissingQueueFix:
      key==='tools'||key==='material'?setupMissingCheckFix:'');
    return <div className={'ck '+item.status+(running==='check'&&index===shown-1?' in':'')} key={key}>
      <i className={'mk '+item.status} aria-hidden="true"/><span className="k">{checkLabels[key]}</span>
      <span className="v">{result}{detail&&!(configMissing&&key==='queue')&&<small>{detail}</small>}
        {checkFailedDetails(item).map((line,index)=><small key={index}>{line}</small>)}</span>
      <span className={'wd '+item.status}>{checkStatus[item.status]}</span>
      {(setupFix||item.status!=='ok')&&<p className="fix"><b>怎么办：</b>{setupFix||fix}</p>}
    </div>;
  };
  const companyHeader=useCompanyHeader();
  const nav=memberNav('editing',route=>goPage('/workspace'+(route==='workbench'?'':'/'+route)),true,user.teamLead);
  return <div className={'hb ed-ui ed-page'+(theme==='dark'?' theme-dark':'')} aria-busy={!old&&(!state||setupLoading)&&!error}
    data-refresh-blocked={preparing||running||state?.install.phase||setupSaving||undefined}>
    {!companyHeader&&<header className="ed-top"><div className="ed-logo"><svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="1" y="7" width="4" height="7" rx="2"/><rect x="8" y="2" width="4" height="16" rx="2"/><rect x="15" y="5" width="4" height="10" rx="2"/>
    </svg><span><b>好麦</b><small>{group}</small></span></div><TopNav className="ed-nav" items={nav}/></header>}
    <main className="ka">
      <div className="khead"><h1>剪辑</h1>{!old&&state?.enabled&&<span className="sub">这台是{group}的剪辑电脑</span>}
        <span className="sp"/>
        {!old&&canSetup&&setup?.configured&&<button type="button" className={'st-pill'+(setupFlash?' flash':'')}
          disabled={setupSaving} aria-expanded={setupOpen} aria-controls={setupOpen?'editing-group-setup':undefined} onClick={()=>{
            setSetupFlash(false);setSetupOpen(!setupOpen);
          }}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.5"/>
            <path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"
              fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
          本组设置 · <b>{setup.maxWindows}</b><span> 个窗口 <span aria-hidden="true">{setupOpen?'▴':'▾'}</span></span>
        </button>}
        {!old&&installed&&<button type="button" className="verbtn" ref={trigger} onClick={()=>setVersionOpen(!versionOpen)}
          aria-expanded={versionOpen}>剪辑包 <b>{current}</b>{pending?.pack==='app'?'→ '+pending.to+' 等剪完':
            choices.some(choice=>choice.next)?<em>有新版</em>:null} ▾</button>}
        {!old&&installed&&versionOpen&&<div className="verp" ref={menu} aria-label="剪辑包版本">
          {choices.filter(choice=>choice.versions.length>0).map(choice=><section className="verpack" key={choice.pack} aria-label={packLabels[choice.pack]}>
            <h4>{packLabels[choice.pack]}</h4>
            {choice.versions.map(version=>{
              const rollback=version===choice.previous||choice.pending?.to===version&&choice.pending.kind==='rollback';
              const release=activity?.releases?.find(row=>row.pack===choice.pack&&row.version===version);
              const detail=[release?shanghaiDate.format(new Date(release.publishedAt)).slice(5)+' 发':null,
                release?.ownGroupOnly?'我们组先跑':version===choice.previous?'上一版':null];
              return <div key={version} className={'vr'+(choice.current===version?' now':'')}><b>{version}</b>
                <small>{detail.filter(Boolean).join(' · ')}</small>
                {version===choice.current?<span className="cur">现在用的</span>:
                  choice.pending?.to===version?<span className="pend">等剪完就{rollback?'退':'换'} · <button className="lnk" disabled={switching}
                    onClick={()=>void changeVersion(choice.pack)}>算了</button></span>:
                  <button className="btn sm" disabled={switching||!!pending} onClick={()=>void changeVersion(choice.pack,version)}>
                    {busy?rollback?'剪完再退':'剪完再换':rollback?'退回这版':'换成这版'}</button>}
              </div>;
            })}
          </section>)}
          {pending?<p className="vnote">等 {pending.busyCount} 条剪完就{pending.kind==='rollback'?'退回':'换成'} {pending.to}，这期间窗口不领新活。</p>:
            busy?<p className="vnote">现在有 {busy} 条正在剪。点了以后，窗口剪完手上这条就不领新活，全剪完自动换，不用盯着。</p>:null}
        </div>}
      </div>
      {!old&&paused&&<div className="pausebar"><i aria-hidden="true"/>管理那边让这台先停一下：窗口剪完手上这条就不领新活了。那边点“继续”，就接着剪。</div>}
      {!old&&canSetup&&setup&&(firstSetup||setupOpen)&&user.groupId&&<EditingSetupPanel key={user.groupId}
        groupId={user.groupId} group={group} setup={setup} onSaved={setupSaved} leaving={!!setupExit}
        saving={setupSaving} onSavingChange={setSetupSaving}
        onClose={setup.configured?()=>setSetupOpen(false):undefined}/>}
      {old?<p role="status" className="ed-message">{oldHost}</p>:
        firstSetup?<div className="st-next">保存以后，这里出<b>装好工具，开工前查一遍</b></div>:
        canSetup&&setup===null?<div className="ed-message" role="alert">没读到本组设置{' '}
          <button type="button" className="btn sm" onClick={()=>{setSetup(undefined);setSetupRetry(retry=>retry+1);}}>重试</button>
        </div>:
        setupLoading||(!state&&!error)?<p role="status" className="ed-message">{setupLoading?'正在读本组设置…':'正在读这台电脑的剪辑状态…'}</p>:
        state&&(!health||running)?<>
          <div className={'hero'+(setupIntro?' st-fresh':'')}><button className="gobtn" type="button" disabled={!!running||preparing||setupSaving||waitingForSetup} onClick={()=>void start()}>
            {running&&<i className="mk spin" aria-hidden="true"/>}{running==='install'?'正在装必备工具…':running==='check'?'正在查…':
              running==='setup'||waitingForSetup&&!setupTimedOut?setupWaitText:installed?'开工前查一遍':'装好工具，开工前查一遍'}</button>
            {running?<small>{running==='install'?'先装工具，装好后自动查':running==='setup'?'用上新设置后自动查':'一项一项查，大约 10 秒'}</small>:
              <span className="three">{!installed&&<>装必备工具 <i>→</i> </>}查 {editingChecks.length} 项 <i>→</i> {canSetup&&setup?'出 '+setup.maxWindows+' 份开工语':'出开工语'}</span>}
            {setupChanged&&!setupTimedOut&&state.enabled?<span className="st-changed"><i aria-hidden="true"/>本组设置刚改过 · 约 1 分钟后好麦收到，再查一遍出新的开工语</span>:
              !running&&<small>上次查：{lastHealth?checkedWhen(lastHealth.at):'还没查过'}</small>}
            {!running&&<span className="peek">{editingChecks.map(key=><span key={key}><i className="mk wait" aria-hidden="true"/>{checkLabels[key]}</span>)}</span>}
          </div>
          {(running==='install'||running==='check')&&<div className="list" aria-label={running==='install'?'安装必备工具':'开工前体检'}>{running==='install'?
            <Installing install={state.install}/>:editingChecks.map(renderRow)}</div>}
        </>:health&&<>
          <div className={'res'+(checkFailed?' bad':'')}>
            {checkFailed?<><div className="big"><span>{configMissing?setupMissingText:'有 '+failed.length+' 项不行，先弄好再开工'}</span></div>
              {!configMissing&&<p className="rs">{failed.map(item=>checkLabels[item.key]).join('、')}：照下面“怎么办”弄好，再查一遍。</p>}
              <button className="btn pri lg" disabled={setupSaving||waitingForSetup} onClick={()=>void start()}>{retryText}</button></>:
              <><div className="big">{windows.length?<><b>{windows.length}</b><span>个开工窗口</span></>:<span>体检通过</span>}
                <small>{warned?'有 '+warned+' 项要留意，不挡开工':editingChecks.length+' 项都行'}</small></div>
              {prompt&&<>
                <div className="cph">开工语 · {group}</div>
                <div className="wins">{windows.map((window,i)=><button type="button" key={window.code} className={'wn '+(copied.includes(i)&&!(i===promptIndex&&!restart)?'done':i===promptIndex&&!restart?'cur':'')}
                  aria-label={'看'+window.name+'的开工语'} aria-pressed={i===promptIndex&&!restart} onClick={()=>setPick(i)}>{window.name}</button>)}</div>
                <div className="cprow"><button className="btn pri lg" disabled={copying} onClick={()=>void copy()}>
                  {restart?windows.length+' 个都复制过了 · 再复制一遍':'复制'+prompt.name+'的开工语'+(windows.length>1?'（'+(promptIndex+1)+'/'+windows.length+'）':'')}</button>
                  <span className="hint">复制一个，就去 Codex 新开一个对话，粘贴发出去</span>
                  <button className="lnk" aria-expanded={pre} onClick={()=>setPre(!pre)}>{pre?'收起':'看全文'}</button></div>
                {pre&&<pre className="pre">{prompt.text}</pre>}
                {hub&&<div className="hubp">
                  <div className="cprow"><button className="btn lg" disabled={copying} onClick={()=>void copyHub()}>复制中枢开工语</button>
                    <span className="hint">中枢也在 Codex 新开一个对话，粘贴发出去</span>
                    <button className="lnk" aria-expanded={hubPre} aria-label={hubPre?'收起中枢开工语':'看中枢开工语全文'}
                      onClick={()=>setHubPre(!hubPre)}>{hubPre?'收起':'看全文'}</button></div>
                  {hubPre&&<pre className="pre">{hub}</pre>}
                </div>}
              </>}</>}
          </div>
          <div className="listh"><b>开工前体检</b><small>{checkedWhen(health.at)}查的</small><span className="sp"/>
            {!checkFailed&&<button className="btn sm" disabled={setupSaving||waitingForSetup} onClick={()=>void start()}>{retryText}</button>}</div>
          <div className="list">{editingChecks.map(renderRow)}</div>
        </>}
      {!old&&!running&&waitingForSetup&&setupTimedOut&&pendingSetup&&<div className="ed-message" role="alert">{setupTimeoutText}{' '}
        <button type="button" className="btn sm" onClick={()=>rememberSetup({...pendingSetup,deadline:Date.now()+setupSyncWait})}>重试</button>
      </div>}
      {!old&&error&&<p className="ed-message" role="alert">{error}</p>}
    </main>
    {toast&&<div className="toast" role="status">{toast}</div>}
    {confirmation&&<EditingDialog confirmation={confirmation} busy={false} error="" close={()=>setConfirmation(undefined)}
      confirm={()=>{setConfirmation(undefined);void confirmation.apply();}}/>}
  </div>;
}
