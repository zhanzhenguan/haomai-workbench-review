import {ManagedVideo} from './ManagedVideo';
import {TopNav} from '../../components/TopNav';
import {perfPageBegin,perfReady} from '../../utils/perf';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { motion } from "framer-motion";
import { bridge } from "../../utils/bridge";
import { api } from "../../utils/api";
import { PrototypeModal } from "../../components/ui";
import {fusionPlanningWait} from "../../../shared/editing/make-text";
import {dedupPacks, makePrefs, type DedupPack, type MakeDownloadItem, type MakeSource, type MakeVersion, type MakePrefs, type MakeState, type MakeResourceState} from "../../../shared/editing/make";
import {DedupDecorationPreview, DedupPackDescription, DedupPackPicker, dedupDecorationLabel, dedupPackName} from "../clone/DedupPackPicker";
import {webStyleNonce} from "../../utils/web-style-nonce";
import css from "../../generated/Make.css?inline";
import {Avatar} from '../../components/Avatar';
import {beginButtonFeedback} from '../motion/motion-feedback';
import {mergeMakeSources} from '../../utils/make-sources';
import {CoverImage} from '../../components/CoverImage';
import {LogoPet} from '../motion/LogoPet';
import {logoDay} from '../../utils/logo-pet-state';
import {DraftDateFolders} from '../workspace/DraftDateFolders';
import {DaySelect, DownloadCardResult, DownloadControls, type DownloadModel} from '../publish/PublishDateControls';
import {dateKey} from '../../utils/draft-dates';
import {groupDedupDates} from '../../utils/dedup-dates';
import {downloadParent, legacyDownloadSuccesses, legacyDownloadSummary} from '../../utils/make-download-results';
import {canMove} from '../motion/PageMotion';
import type {WorkspaceDownloadResult} from '../../utils/workspace-downloads';
import '../../styles/clone/dedup-dates.css';
import '../../styles/clone/make-card.css';
import type {CurrentUser} from '../../../shared/schema';
import type {memberNav} from '../../utils/navigation';

const empty: MakeState = {versions: [], sources: [], draft: {}, resources: []};
const duration = (seconds = 0) => {const total = Math.max(0, Math.round(seconds));return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");};
const megabytes = (bytes = 0) => Math.ceil(bytes / 1024 ** 2);
const working = (row: MakeVersion) => !["done", "failed"].includes(row.status);
const noArrivals: [] = [];
type Page = "dedup" | "remix";
// Old bridges only report completion to the page that started the request.
// Keep its id until that call settles, including while the page is unmounted.
// App retains this user object across navigation and replaces it on login.
const legacyDownloads=new WeakMap<CurrentUser,string>();
const legacyChanges=new EventTarget();
const legacyWait='上一批还在下载，等它下完';
function onLegacyDownload(change:()=>void){
  legacyChanges.addEventListener('change',change);
  return ()=>legacyChanges.removeEventListener('change',change);
}
type ResourceKind = MakeResourceState["kind"];
type ResourceSample = {time:number;bytes:number};
type DedupDownload = {
  phase:'run'|'done'|'error'|'stop'; total:number; current?:string|null; results:WorkspaceDownloadResult[];
  versionIds?:string[]; folderPath?:string; summary?:string; stopping?:boolean;
};
function downloadItem(item:MakeDownloadItem,name='成片'):WorkspaceDownloadResult{
  const common={videoId:item.versionId,name};
  if(item.ok)return {...common,ok:true,path:item.path};
  if(item.code==='missing')return {...common,ok:false,code:item.code,reason:'成品找不到',fix:'原片过期了',retry:true};
  return {...common,ok:false,code:item.code,retry:true,
    reason:item.code==='cover'?'封面没存好':'成片没复制完整',
    fix:item.code==='cover'?'可以再试一次':'检查成品和下载文件夹后再试'};
}
const makePrefsKey=(userId:string)=>'haomai:make-prefs:'+userId;
function cachedMakePrefs(userId:string){
  try{return makePrefs.parse(JSON.parse(localStorage.getItem(makePrefsKey(userId))||'null'));}
  catch{return undefined;}
}
function rememberMakePrefs(userId:string,value:MakePrefs){
  try{localStorage.setItem(makePrefsKey(userId),JSON.stringify(value));}catch{/* The server still owns the saved preferences. */}
}

// A page can leave while the host keeps downloading. Keep pending and failed
// attempts with that host so remounts and preference reloads do not start over.
type ResourceAttempt = {promise:Promise<MakeResourceState>;failed:boolean};
const resourceAttempts = new WeakMap<object,Map<ResourceKind,ResourceAttempt>>();
function requestResource(host:NonNullable<ReturnType<typeof bridge>>,kind:ResourceKind,retry:boolean) {
  const attempts=resourceAttempts.get(host)||new Map<ResourceKind,ResourceAttempt>();
  resourceAttempts.set(host,attempts);
  const previous=attempts.get(kind);
  if(previous&&(!retry||!previous.failed))return previous.promise;
  const attempt:ResourceAttempt={failed:false,promise:Promise.resolve().then(()=>host.makeResources!({kind})).then(value=>{
    // Completed downloads may be checked again later (for example after files
    // are removed); only an unfinished or failed attempt needs to be retained.
    if(attempts.get(kind)===attempt)attempts.delete(kind);
    return value;
  },error=>{attempt.failed=true;throw error;})};
  attempts.set(kind,attempt);
  return attempt.promise;
}
type Picker = "dedup" | "a" | "b" | null;
type Draft = {publish?:{videoIds:string[]};dedup?: {items?: {fileKey: string}[]; added?: string[]}; remix?: {a?: string; b?: string[]}};
type StateRead = {
  generation:number; versions:MakeVersion[]; revision?:string; running?:Promise<MakeState|undefined>; again:boolean; picker:boolean;
};
const Check = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>;

export function MakePage({user, theme, page, workspace, nav, openMe, navigate, addToPublish}: {
  user: CurrentUser; theme: string; page: Page; workspace: any; nav:ReturnType<typeof memberNav>;openMe():void;
  navigate(page: string): void; addToPublish(ids: string[]): Promise<void>;
}) {
  useEffect(()=>{perfPageBegin(page);},[page]);
  const host = bridge(!!workspace?.config.enableMock), alive = useRef(true);
  const [prefsError,setPrefsError]=useState(''),[prefsReading,setPrefsReading]=useState(false),[stateError,setStateError]=useState('');
  const prefsGeneration=useRef(0),downloadChoice=useRef<string>();
  const trafficSupported = host?.capabilities?.trafficDedup === 1;
  const packSupported = page === "dedup" && host?.capabilities?.dedupPacks === 1;
  const recycleSupported=host?.capabilities?.recycleMake===1||host?.isMock===true;
  const [deleting,setDeleting]=useState<MakeVersion|null>(null);
  const [state, setState] = useState<MakeState>(empty), [prefs, setPrefs] = useState<MakePrefs>(()=>makePrefs.parse({}));
  const dedupTraffic = page === "dedup" && trafficSupported && prefs.dedupTraffic === true;
  const dedupPack = packSupported ? prefs.dedupPack ?? "oct7" : "oct7";
  const primaryResource = page === "dedup" ? dedupPacks[dedupPack].kind : "remix";
  const requiredKinds: ResourceKind[] = page === "remix" && prefs.remixDeco ? ["remix", "dedup"] : [primaryResource];
  const packNotice = useRef(0);
  const [draft, setDraft] = useState<Draft>({}), draftRef = useRef<Draft>({}), save = useRef(Promise.resolve());
  const draftItemRevisions=useRef(new Map<string,number>()),draftRevision=useRef(0);
  const stateRead=useRef<StateRead>();
  const [pickerSources,setPickerSources]=useState<MakeSource[]>([]);
  const [tab, setTab] = useState("all"), [pick, setPick] = useState<Picker>(null), [filter, setFilter] = useState("all"), [pickKeys, setPickKeys] = useState<string[]>([]);
  const [day,setDay]=useState<string>(),[requested,setRequested]=useState<string>();
  const requestedDay=useRef<string>();
  const [batchDownload,setBatchDownload]=useState<DedupDownload>(),batchRequest=useRef<string>();
  const [readingDownload,setReadingDownload]=useState(page==='dedup'&&!!host?.makeDownloadStatus);
  const startedDownload=useRef<string>();
  const legacyBatch=useSyncExternalStore(onLegacyDownload,()=>host?.makeDownloadStatus?undefined:legacyDownloads.get(user));
  const waitingForBatch=!!legacyBatch&&legacyBatch!==startedDownload.current;
  const latestVersions=useRef(state.versions);latestVersions.current=state.versions;
  const [redoIds,setRedoIds]=useState<Record<string,string>>({});
  const reel=useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string[]>([]), [preview, setPreview] = useState<MakeVersion | null>(null), [previewUrl, setPreviewUrl] = useState(""), [lines, setLines] = useState<{source: string; text: string; start: number}[]>([]);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  const [hover, setHover] = useState<string | null>(null), [hoverUrls, setHoverUrls] = useState<Record<string, string>>({}), [sure, setSure] = useState(false), [toast, setToast] = useState<{message:string; pack?:boolean}>(), [folder, setFolder] = useState("");
  const [folderPath,setFolderPath]=useState(''),[restoreDismissed,setRestoreDismissed]=useState(false);
  const [resourceKinds, setResourceKinds] = useState<MakeResourceState[]>([]), [prefsLoaded, setPrefsLoaded] = useState(false), [clock, setClock] = useState(Date.now());
  const resourcePending=useRef(new Map<ResourceKind,Promise<void>>()),resourceSamples=useRef(new Map<ResourceKind,ResourceSample[]>()),resourceStartedAt=useRef(new Map<ResourceKind,number>());
  useEffect(()=>{if(prefsLoaded||!host?.makeState)perfReady(page);},[page,prefsLoaded,!!host?.makeState]);
  const [resourceDownloading,setResourceDownloading]=useState<ResourceKind[]>([]),[resourceErrors,setResourceErrors]=useState<ResourceKind[]>([]);
  const previewVideo = useRef<HTMLVideoElement>(null);
  const [busy, setBusy] = useState(false), refreshTimer = useRef<ReturnType<typeof setTimeout>>();
  const [readingSources,setReadingSources]=useState(false),sourceReadPending=useRef(false);
  const say = (message: string, pack = false) => {if (alive.current) setToast({message, pack});};
  const act = async (work: () => Promise<unknown>) => {if (busy) return;const finish=beginButtonFeedback();let succeeded=false;setBusy(true);try {await work();succeeded=true;}catch(error: any){say(error.message || "这次没办好，再试一次");}finally {if (alive.current) setBusy(false);finish(succeeded);}};
  const acceptDraft=(next:Draft)=>{
    const before=new Set(draftRef.current.dedup?.items?.map(item=>item.fileKey));
    const after=new Set(next.dedup?.items?.map(item=>item.fileKey));
    const revisions=draftItemRevisions.current;
    for(const key of before)if(!after.has(key))revisions.delete(key);
    for(const key of after)if(!before.has(key))revisions.set(key,++draftRevision.current);
    draftRef.current=next;setDraft(next);
  };
  const reload = (fresh=true,picker=false) => {
    if(!host?.makeState || !alive.current)return Promise.resolve(undefined);
    const generation=prefsGeneration.current;
    if(stateRead.current?.generation!==generation)stateRead.current={generation,versions:[],again:false,picker:false};
    const read=stateRead.current;
    read.again||=fresh;read.picker||=picker;
    if(read.running)return read.running;
    const live=()=>alive.current&&prefsGeneration.current===generation;
    read.running=(async()=>{
      let value:MakeState|undefined;
      do{
        const listPicker=read.picker,pending=save.current;read.again=false;read.picker=false;
        await pending.catch(()=>{});
        if(!live())return;
        if(host.makeStateView){
          const {versions,changed,order,revision,pickerSources,...next}=await host.makeStateView({
            line:page,revision:read.revision,...(listPicker?{picker:true as const}:{}),
          });
          if(!live())return;
          if(versions)read.versions=versions;
          else if(order||changed?.length){
            const rows=new Map(read.versions.map(row=>[row.id,row]));
            for(const row of changed||[])rows.set(row.id,row);
            read.versions=order?order.map(id=>rows.get(id)!):[...rows.values()];
          }
          read.revision=revision;
          if(pickerSources)setPickerSources(pickerSources);
          value={...next,versions:read.versions};
        }else value=await host.makeState!();
        if(!live())return;
        setState(value);readResources(value.resources);
        if(pending===save.current)acceptDraft(value.draft as Draft);
        if(value.downloadFolder){setFolder(value.downloadFolder.folderRef);setFolderPath(value.downloadFolder.path);}
      }while(read.again||read.picker);
      return value;
    })().finally(()=>{read.running=undefined;});
    return read.running;
  };
  const sampleResource=(kind:ResourceKind,bytes:number)=>{
    if(bytes<=0)return;const now=Date.now(),old=resourceSamples.current.get(kind)||[],last=old.at(-1);
    if(last?.bytes===bytes)return;
    if(!resourceStartedAt.current.has(kind)||last&&bytes<last.bytes)resourceStartedAt.current.set(kind,now);
    // Coalesce startup's cached-file prefixes into one baseline before measuring bytes received.
    const warmingUp=now-resourceStartedAt.current.get(kind)!<5000;
    const recent=warmingUp||last&&bytes<last.bytes?[]:old.filter(sample=>now-sample.time<=60000);
    resourceSamples.current.set(kind,[...recent,{time:now,bytes}]);
  };
  const loadPrefs=async()=>{
    const generation=prefsGeneration.current;
    setPrefsReading(true);setPrefsError('');
    try{
      const habits=await api<MakePrefs>('/workspace/make-prefs');
      rememberMakePrefs(user.id,habits);
      if(alive.current&&generation===prefsGeneration.current){setPrefs(habits);setPrefsLoaded(true);}
    }catch{
      if(alive.current&&generation===prefsGeneration.current){
        const habits=host&&!host.isMock?cachedMakePrefs(user.id):undefined;
        if(habits){setPrefs(habits);setPrefsLoaded(true);}
        else setPrefsError('没读到做片偏好');
      }
    }finally{if(alive.current&&generation===prefsGeneration.current)setPrefsReading(false);}
  };
  const loadState=async(fresh=false)=>{const generation=prefsGeneration.current;try{await reload(fresh);if(alive.current&&prefsGeneration.current===generation)setStateError('');}catch{if(alive.current&&prefsGeneration.current===generation)setStateError('没读到电脑上的做片列表');}};
  const readResources=(values:MakeResourceState[])=>{for(const value of values)sampleResource(value.kind,value.downloadedBytes);setResourceKinds(values);};
  const ensureResources = async (kinds: ResourceKind[],retry=false) => {await Promise.all(kinds.map(kind => {
    const pending=resourcePending.current.get(kind);if(pending)return pending;
    resourceSamples.current.delete(kind);
    resourceStartedAt.current.set(kind,Date.now());
    setResourceDownloading(old=>[...old.filter(value=>value!==kind),kind]);setResourceErrors(old=>old.filter(value=>value!==kind));
    const request=(async()=>{try{
      const value=await requestResource(host!,kind,retry);if(alive.current)setResourceKinds(old=>[...old.filter(item=>item.kind!==kind),value]);
    }catch(error:any){
      if(alive.current){setResourceErrors(old=>[...old.filter(value=>value!==kind),kind]);setResourceKinds(old=>[...old.filter(item=>item.kind!==kind),{...(old.find(item=>item.kind===kind)||{kind,percent:0,downloadedBytes:0,downloadBytes:0}),ready:false,message:error.message||'这次没下好，再试一次'}]);}
      throw error;
    }finally{resourcePending.current.delete(kind);if(alive.current)setResourceDownloading(old=>old.filter(value=>value!==kind));}})();
    resourcePending.current.set(kind,request);return request;
  }));};
  useEffect(() => {
    alive.current = true;prefsGeneration.current++;setPrefsLoaded(false);setPickerSources([]);let unsubscribe = () => {}, offEvent = () => {};
    if (!workspace || workspace.config.enableMake!==true) return;
    if (!host?.makeState || !host.makeResources) say("更新好麦后能用");
    else {
      unsubscribe = host.onMakeProgress?.(event => {
        if (!alive.current) return;
        if (event.type === "resource") {sampleResource(event.kind!,event.downloadedBytes||0);setResourceKinds(old => [...old.filter(item => item.kind !== event.kind), {kind:event.kind!, ready:event.status === 'done',percent:event.percent,downloadedBytes:event.downloadedBytes||0,downloadBytes:event.downloadBytes||0,message:event.message}]);}
        else {
          if(!host.makeStateView)setState(old => ({...old, versions: old.versions.map(row => row.id === event.versionId ? {...row, status: event.status, percent: event.percent, message: event.message} : row)}));
          refreshTimer.current??=setTimeout(()=>{refreshTimer.current=undefined;void reload().catch(()=>{});},200);
        }
      }) || (() => {});
      offEvent = host.onEvent?.(() => void reload().catch(() => {})) || (() => {});
      void loadState();void loadPrefs();
    }
    const timer = setInterval(() => setClock(Date.now()), 1000), polling = setInterval(() => void loadState(), 5000);
    return () => {prefsGeneration.current++;alive.current = false;unsubscribe();offEvent();clearInterval(timer);clearInterval(polling);clearTimeout(refreshTimer.current);refreshTimer.current=undefined;};
  }, [host, page, user.id, !!workspace]);
  useEffect(() => {if (prefsLoaded && host?.makeResources) void ensureResources(requiredKinds).catch(error => say(error.message));}, [page,prefsLoaded,prefs.remixDeco,primaryResource]);
  useEffect(() => {if (!toast) return;const timer = setTimeout(() => setToast(undefined), 3200);return () => clearTimeout(timer);}, [toast]);
  useEffect(() => {setTab("all");setSelected([]);setPreview(null);setDay(undefined);setRequested(undefined);requestedDay.current=undefined;setBatchDownload(undefined);setRedoIds({});return()=>{batchRequest.current=undefined;startedDownload.current=undefined;};}, [page]);
  useEffect(()=>{
    if(page!=='dedup'||!host?.makeDownloadStatus){setReadingDownload(false);return;}
    let closed=false,reading=false,dirty=false,attachedId:string|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    setReadingDownload(true);
    const read=async()=>{
      dirty=true;if(reading)return;
      reading=true;
      try{
        while(dirty&&!closed){
          dirty=false;
          const run=await host.makeDownloadStatus!(attachedId);
          if(closed||startedDownload.current||!run)break;
          attachedId??=run.requestId;
          batchRequest.current=run.phase==='run'?run.requestId:undefined;
          const names=new Map(latestVersions.current.map(row=>[row.id,row.product]));
          setBatchDownload(!run.folderPath&&run.phase==='done'?undefined:{
            ...run,folderPath:run.folderPath||undefined,summary:run.message,
            phase:run.phase==='done'&&run.stopping&&run.results.length<run.versionIds.length?'stop':run.phase,
            total:run.versionIds.length,results:run.results.map(item=>downloadItem(item,names.get(item.versionId))),
          });
        }
      }catch{/* The legacy controls remain available if the host does not reply. */}
      finally{reading=false;if(!closed)setReadingDownload(false);}
    };
    const off=host.onMakeDownloadChange?.((requestId,finished)=>{
      if(startedDownload.current||attachedId&&attachedId!==requestId)return;
      if(finished){clearTimeout(timer);timer=undefined;void read();}
      else timer??=setTimeout(()=>{timer=undefined;void read();},120);
    });
    void read();
    return()=>{closed=true;clearTimeout(timer);off?.();};
  },[host,page,user.id]);
  const writeDraft = (next: Draft) => {
    acceptDraft(next);
    save.current = save.current.catch(() => {}).then(async () => {if (alive.current) await host?.makeSaveDraft?.(next);}).catch(error => say(error.message));
  };
  const changePrefs = (patch: Partial<MakePrefs>, onSaved?: () => void) => {
    if(!prefsLoaded)return;
    const next = {...prefs, ...patch};setPrefs(next);
    const {dedupPack, ...settings} = next;
    const body = patch.dedupPack === undefined ? settings : {...settings, dedupPack};
    save.current = save.current.catch(() => {}).then(async () => {
      if (!alive.current) return;
      await api("/workspace/make-prefs", {method: "PUT", body});
      rememberMakePrefs(user.id,next);
      onSaved?.();
    }).catch(error => say(error.message));
  };
  const selectPack = (pack: DedupPack) => {
    if (pack === dedupPack) return;
    const notice = ++packNotice.current;
    changePrefs({dedupPack: pack}, () => {
      if (notice === packNotice.current) say("下次打开也是“" + dedupPackName(pack) + "”", true);
    });
  };
  const packPicker = packSupported && <DedupPackPicker pack={dedupPack} disabled={!prefsLoaded} onSelect={selectPack} />;
  const library=useMemo(()=>mergeMakeSources([...pickerSources,...state.sources],workspace?.items||[]),[pickerSources,state.sources,workspace?.items]);
  const source = (key?: string) => library.find(source => source.fileKey === key);
  const inputs = (draft.dedup?.items || []).map(ref => source(ref.fileKey)).filter(Boolean) as MakeSource[];
  const a = source(draft.remix?.a), bs = (draft.remix?.b || []).map(key => source(key)).filter(Boolean) as MakeSource[];
  const rows = useMemo(() => {
    const line = state.versions.filter(row => row.line === page);
    if(page!=='dedup')return line;
    const replacements=new Set(line.map(row=>row.id));
    return line.filter(row=>!replacements.has(redoIds[row.id]));
  }, [state.versions,page,redoIds]);
  const done = rows.filter(row => row.status === "done"), active = rows.filter(working), failed = rows.filter(row => row.status === "failed");
  const filtered = useMemo(() => {
    const endStatus=page==='dedup'?'done':'failed';
    return rows.filter(row=>tab==='all'||tab==='done'&&row.status==='done'||tab==='work'&&working(row)||tab==='failed'&&row.status==='failed')
      .reverse().sort((a,b)=>Number(a.status===endStatus)-Number(b.status===endStatus));
  },[rows,tab,page]);
  const today=dateKey.format(clock);
  const dates=useMemo(()=>page==='dedup'?groupDedupDates(filtered,today):[],[page,filtered,today]);
  const dateFolders=useMemo(()=>dates.map(group=>group.date),[dates]);
  const batchIds=useMemo(()=>new Set(batchDownload?.versionIds),[batchDownload?.versionIds]);
  const restoredDate=batchIds.size?dates.find(group=>group.done.some(row=>batchIds.has(row.id))):undefined;
  useEffect(()=>{
    if(startedDownload.current||!restoredDate||batchIds.size>=restoredDate.done.length)return;
    setSelected(restoredDate.done.filter(row=>batchIds.has(row.id)).map(row=>row.id));
  },[restoredDate,batchIds]);
  const activeDate=dates.find(group=>group.date.key===day)??restoredDate??dates[0];
  const visible=page==='dedup'?activeDate?.versions??[]:filtered;
  const downloadingBatch=batchDownload?.phase==='run';
  const downloadOutcomes=useMemo(()=>new Map(batchDownload?.results.map(item=>[item.videoId,item])),[batchDownload?.results]);
  const setDateTab=(next:string)=>{
    if(page==='dedup'){
      if(batchRequest.current||next===tab)return;
      requestedDay.current=undefined;setRequested(undefined);setDay(activeDate?.date.key);
      setSelected([]);setBatchDownload(undefined);
    }
    setTab(next);
  };
  const required = requiredKinds.map(kind => resourceKinds.find(item => item.kind === kind));
  const bytes = required.reduce((n,item)=>n+(item?.downloadBytes||0),0), downloaded = required.reduce((n,item)=>n+(item?.downloadedBytes||0),0);
  const resource = {ready: required.every(item=>item?.ready),downloadBytes:bytes,downloadedBytes:downloaded,percent:bytes?Math.min(100,Math.round(downloaded/bytes*100)):0,message:required.find(item=>!item?.ready)?.message||'正在查看资源清单'};
  const downloadingResources=requiredKinds.some(kind=>resourceDownloading.includes(kind));
  const retryResources=!downloadingResources&&requiredKinds.some(kind=>resourceErrors.includes(kind));
  const resourceMessages=required.filter(item=>!item?.ready).map(item=>item?.message||'');
  const resourceNotice=resourceMessages.find(message=>message.includes('秒后自动接着下'))||resourceMessages.find(message=>message.includes('随后自动接着下'));
  const remaining=required.filter(item=>!item?.ready).map(item=>{
    if(!item)return null;const samples=(resourceSamples.current.get(item.kind)||[]).filter(sample=>clock-sample.time<=60000),first=samples[0],last=samples.at(-1);
    if(!first||!last||clock-last.time>=30000||last.time-first.time<10000||last.bytes<=first.bytes)return null;
    return Math.max(0,item.downloadBytes-item.downloadedBytes)/((last.bytes-first.bytes)/(last.time-first.time)*1000);
  });
  const remainingMinutes=downloadingResources&&remaining.length&&remaining.every(value=>value!==null)?Math.max(1,Math.ceil(Math.max(...remaining as number[])/60)):undefined;
  const available = !!(page === 'dedup' ? host?.dedupStart : host?.remixStart) && resource.ready && prefsLoaded;
  const openPick = (value: Picker) => {
    setPick(value);setFilter("all");setPickKeys((value === "dedup" ? inputs.map(source => source.fileKey) : value === "a" ? a ? [a.fileKey] : [] : bs.map(source => source.fileKey)).filter(key=>!source(key)?.missing));
    if(host?.makeStateView){
      setReadingSources(true);
      const generation=prefsGeneration.current;
      void reload(true,true).catch(()=>say('没读到电脑上的片子，再试一次')).finally(()=>{
        if(alive.current&&prefsGeneration.current===generation&&!sourceReadPending.current)setReadingSources(false);
      });
    }
  };
  const choose = (key: string) => {
    if (pick === "b" && key === a?.fileKey || pick === "a" && bs.some(source => source.fileKey === key)) {say("A、B不能是同一条");return;}
    const multiple = pick === "dedup" || pick === "b" && prefs.remixMode === "fusion", max = pick === "dedup" ? 20 : 5;
    if (!multiple) setPickKeys([key]); else if (pickKeys.includes(key)) setPickKeys(pickKeys.filter(value => value !== key)); else if (pickKeys.length >= max) say("最多 " + max + " 条"); else setPickKeys([...pickKeys, key]);
  };
  const dropped = async (files?: File[], chooseFolder = false) => {
    if (!host) {say("请在好麦里打开");return;}
    if(sourceReadPending.current)return;sourceReadPending.current=true;setReadingSources(true);
    try {
    const selection = await host.selectFolder({purpose: page, maxDepth: 2, skipPublished: true, ...(files ? {droppedFiles: files} : {}), ...(chooseFolder ? {chooseFolder: true} : {})});
    if(!selection)return;
    const unreadable=selection.unreadable||[];
    if(unreadable.length){
      const names=unreadable.slice(0,3).map(({name,reason})=>name+'（'+reason+'）').join('、');
      say('这几条没读到，请重新选 · '+names+(unreadable.length>3?'，另有 '+(unreadable.length-3)+' 条':''));
    }
    if(!selection.files.length)return;
    await reload(true,true);
    if (pick) {const keys=selection.files.map(file=>file.fileKey).filter(key=>pick!=='b'||key!==a?.fileKey);setPickKeys(keys.slice(0,pick==='dedup'?20:pick==='a'||prefs.remixMode==='interleave'?1:5));}
    else if (page === "dedup") {
      const items = [...(draftRef.current.dedup?.items||[]), ...selection.files.map(file => ({fileKey: file.fileKey}))].filter((ref, index, all) => all.findIndex(other => other.fileKey === ref.fileKey) === index);
      if (items.length > 20) throw new Error("一次最多 20 条，分开挑一下");
      writeDraft({...draftRef.current, dedup: {...draftRef.current.dedup, items}});
    } else {const files=selection.files;const primary=a?.fileKey||files[0]?.fileKey;const next=[...bs.map(item=>item.fileKey),...files.map(item=>item.fileKey)].filter((key,index,all)=>key!==primary&&all.indexOf(key)===index);
      if(next.length>(prefs.remixMode==='fusion'?5:1))throw new Error(prefs.remixMode==='fusion'?'最多放 5 条 B，分开做一下':'同文案交错只放一条 A 和一条 B');
      writeDraft({...draftRef.current,remix:{a:primary,b:next}});
    }
    } finally {sourceReadPending.current=false;if(alive.current)setReadingSources(false);}
  };
  const start = () => void act(async () => {
    if(!prefsLoaded)throw new Error('先读到你的做片偏好，再点开始');
    let notice="已经排好了，做好的自动进“可以发”";
    if (page==='dedup'&&!inputs.length) {openPick('dedup');return;}
    if (!host || !available) throw new Error('等要用的东西下好再开始');
    if((page==='dedup'?inputs:[a,...bs]).some(item=>item?.missing))throw new Error('原片找不到了，重新挑一条');
    if (page === "dedup") {
      const submitted=new Map(inputs.map(item=>[item.fileKey,draftItemRevisions.current.get(item.fileKey)]));
      const result=await host.dedupStart!({items:inputs,copies:prefs.dedupCopies,...(dedupTraffic?{traffic:true}:{}),...(packSupported?{pack:dedupPack}:{})});
      if(result?.versionIds?.length===submitted.size*prefs.dedupCopies){
        const current=draftRef.current;
        const items=(current.dedup?.items||[]).filter(({fileKey})=>!submitted.has(fileKey)||submitted.get(fileKey)!==draftItemRevisions.current.get(fileKey));
        if(items.length!==current.dedup?.items?.length)writeDraft({...current,dedup:{...current.dedup,items}});
      }
    }
    else {if (!a || !bs.length) throw new Error("先放主视频A和另一条B");const result=await host.remixStart!({mode: prefs.remixMode, a, b: bs, versions: prefs.remixVersions, dedup: prefs.remixDeco});if(prefs.remixMode==="interleave"&&result.versionIds.length<prefs.remixVersions)notice="这两条最多做 3 版，这次排了 "+result.versionIds.length+" 版";}
    await reload();say(notice);
  });
  const wasPublished=(row:MakeVersion)=>!!row.publishedAt||!!workspace?.items?.some((item:any)=>item.id===row.videoId&&item.st==='done');
  const inList=(row:MakeVersion)=>!wasPublished(row)&&(row.added!==undefined?row.added:!!draft.dedup?.added?.includes(row.id));
  const add = async (versions: MakeVersion[]) => {
    if(versions.some(wasPublished))throw new Error('这版已发过，重新做一版再加');
    const ready = versions.filter(row => row.videoId);if (ready.length !== versions.length) throw new Error("正在放进“可以发”，稍后再点一下");
    await addToPublish(ready.map(row => row.videoId!));
    // The parent has just persisted a new publish selection. Refresh that
    // draft before saving the added markers so an older publish list cannot
    // replace it on the second or subsequent click.
    await reload();
    const added = [...new Set([...(draftRef.current.dedup?.added || []), ...ready.map(row => row.id)])];writeDraft({...draftRef.current, dedup: {...draftRef.current.dedup, added}});
    await save.current;await reload();
    setSelected([]);say("加进发布单了，去“发布”定时间、选号");
  };
  const checkDownload=()=>{if(!host?.makeDownloadStatus&&legacyDownloads.has(user))throw Error(legacyWait);};
  const download = async (versions: MakeVersion[]) => {checkDownload();if(!host?.makeDownload)throw new Error('请在新版好麦里打开');const opened=versions.length===1&&!!versions[0].downloadedTo;const result=await host.makeDownload({versionIds:versions.map(row=>row.id),...(downloadChoice.current||!opened&&folder?{folderRef:downloadChoice.current||folder}:{})});if(!result.length)return;setSelected([]);await reload();say((host.isMock?'演示：':'')+(opened?'文件夹已准备好':'下好了，每版一个文件夹带封面，去发布点“从文件夹添加”'));};
  const retryDownloadItem=async(row:MakeVersion)=>{
    checkDownload();
    const folderRef=downloadChoice.current||folder;
    const [copy]=await host!.makeDownload!({versionIds:[row.id],...(folderRef?{folderRef}:{})});
    if(!copy)return;
    setBatchDownload(old=>old?{...old,results:old.results.map(item=>item.videoId===row.id?{videoId:row.id,name:row.product,ok:true,path:copy.path}:item)}:old);
    await reload();
  };
  const changeDownloadFolder=()=>void act(async()=>{
    const selection=await host?.selectFolder({purpose:"download",maxDepth:2,skipPublished:true});
    if(!selection)return;
    const ref=selection.folderRef||selection.path;
    downloadChoice.current=ref;setFolder(ref);setFolderPath(selection.path);
    setBatchDownload(undefined);
  });
  const downloadDay=async(versions:MakeVersion[])=>{
    checkDownload();
    if(batchRequest.current||readingDownload||!versions.length)return;
    if(!host?.makeDownload)throw new Error('请在新版好麦里打开');
    if(!host.makeDownloadDetailed&&versions.length>200)throw new Error('一次最多下载 200 份，勾一部分再下载');
    const requestId=crypto.randomUUID();
    batchRequest.current=requestId;
    startedDownload.current=requestId;
    if(!host.makeDownloadStatus){
      legacyDownloads.set(user,requestId);
      legacyChanges.dispatchEvent(new Event('change'));
    }
    const finishLegacy=()=>{
      if(legacyDownloads.get(user)!==requestId)return;
      legacyDownloads.delete(user);
      legacyChanges.dispatchEvent(new Event('change'));
    };
    const versionIds=versions.map(row=>row.id);
    const folderRef=downloadChoice.current||folder;
    const input={versionIds,...(folderRef?{folderRef}:{})};
    const names=new Map(versions.map(row=>[row.id,row.product]));
    const run:DedupDownload={phase:'run',total:versions.length,versionIds,results:[]};
    const current=()=>alive.current&&batchRequest.current===requestId;
    setDay(activeDate?.date.key);
    setBatchDownload(run);
    try{
      if(host.makeDownloadDetailed){
        const present=(item:MakeDownloadItem)=>downloadItem(item,names.get(item.versionId));
        const result=await host.makeDownloadDetailed({...input,requestId,onProgress:event=>{
          if(!current())return;
          const finished=event.finished&&present(event.finished);
          setBatchDownload(old=>old?.phase==='run'?{...old,current:event.current,
            results:finished?[...old.results,finished]:old.results}:old);
        }}).finally(finishLegacy);
        if(current())setBatchDownload(result.folderPath?{...run,phase:result.results.length<run.total?'stop':'done',
          folderPath:result.folderPath,results:result.results.map(present)}:undefined);
        await reload().catch(()=>{});
      }else{
        try{
          const result=await host.makeDownload(input).finally(finishLegacy);
          const fresh=await reload().catch(()=>undefined);
          if(current())setBatchDownload(result.length?{...run,phase:'done',
            folderPath:fresh?.downloadFolder?.path||folderPath||downloadParent(result[0].path),
            results:result.map(item=>({videoId:item.versionId,name:names.get(item.versionId)||'成片',ok:true,path:item.path})),
          }:undefined);
        }catch(error){
          const summary=legacyDownloadSummary(error);
          if(!summary)throw error;
          const fresh=await reload().catch(()=>undefined);
          const target=fresh?.downloadFolder?.path||folderPath;
          if(current())setBatchDownload({...run,phase:'done',folderPath:target,summary:summary.message,
            results:legacyDownloadSuccesses(versions,fresh?.versions||[],target,summary.good)});
        }
      }
    }catch(error){
      if(current())setBatchDownload(old=>old?{...old,phase:'error',current:null,summary:error instanceof Error?error.message:'这批没下完'}:old);
      await reload().catch(()=>{});
      throw error;
    }finally{
      finishLegacy();
      if(batchRequest.current===requestId)batchRequest.current=undefined;
    }
  };
  const stopDownload=()=>{
    const id=batchRequest.current;
    if(!id||!host?.makeDownloadStop)return;
    setBatchDownload(old=>old?.phase==='run'?{...old,stopping:true}:old);
    void host.makeDownloadStop(id).catch(error=>{
      if(batchRequest.current!==id)return;
      setBatchDownload(old=>old?.phase==='run'?{...old,stopping:false}:old);
      say(error.message||'没停下来，再试一次');
    });
  };
  const openDownload=()=>void act(async()=>{
    const currentFolder=await host?.downloadFolder?.();
    if(currentFolder&&currentFolder.path!==batchDownload?.folderPath)throw new Error('下载位置已经换了，这批在 '+batchDownload?.folderPath);
    const result=await host?.openDownloadFolder?.();
    if(result?.opened===false)throw new Error(result.reason);
  });
  const jumpToMissing=()=>{
    const missing=new Set(batchDownload?.results.filter(row=>!row.ok).map(row=>row.videoId));
    const cards=Array.from(reel.current?.querySelectorAll<HTMLElement>('.card[data-video-id]')||[]).filter(card=>missing.has(card.dataset.videoId!));
    cards[0]?.scrollIntoView({behavior:canMove()?'smooth':'auto',block:'center'});
    for(const card of cards){
      card.classList.remove('pub-download-pulse');void card.offsetWidth;card.classList.add('pub-download-pulse');
    }
  };
  const showPreview = async (row: MakeVersion) => {const result = await host?.makePreview?.({versionId: row.id});if (!result) throw new Error("请在新版好麦里打开");setPreview(row);setPreviewUrl(result.url);setLines(result.lines);setSure(false);};
  const again = async (row: MakeVersion) => {await host?.makeAgain?.({versionId: row.id,...(row.line==='remix'&&row.status==='done'?{dedup:prefs.remixDeco}:{})});setPreview(null);await reload();say(row.status === "failed" ? "已经重新排好了" : page === "dedup" ? "换了一套装饰，重新排队做" : "重新排了一版");};
  const redoMissing=async(row:MakeVersion)=>{
    const replacement=await host?.makeAgain?.({versionId:row.id});
    const id=replacement?.versionIds[0];
    if(!id)throw new Error('这份没重新排上，稍后再试');
    if(id!==row.id)setRedoIds(old=>({...old,[row.id]:id}));
    setSelected(old=>old.filter(value=>value!==row.id));
    const fresh=await reload();
    const next=fresh?.versions.find(value=>value.id===id);
    if(next){
      const key=dateKey.format(next.status==='done'?next.completedAt??next.createdAt:next.createdAt);
      if(key!==activeDate?.date.key){setDay(key);setSelected([]);setBatchDownload(undefined);}
      if(tab==='done'&&working(next))setTab('work');
    }
    setBatchDownload(old=>old?{...old,results:old.results.filter(item=>item.videoId!==row.id)}:old);
    say('重新做一份，做好了自己出现在“好了”里');
  };
  const reselect = (row: MakeVersion) => {const missing=row.sources.findIndex(source=>source.missing);const side=missing===0?'a':'b';
    writeDraft({...draftRef.current,remix:{a:side==='a'?undefined:row.sources[0].fileKey,b:row.sources.slice(1).filter(source=>!source.missing).map(source=>source.fileKey)}});openPick(side);setPickKeys([]);
  };
  const deleteVersion=async(row:MakeVersion)=>{
    if(row.videoId){
      const policy=await api<{records:{protected:boolean}[]}>('/workspace/make-policy?deleting='+encodeURIComponent(row.videoId));
      if(policy.records[0]?.protected)throw Error('这份正在发布或还待核对，确认后再删');
    }
    return host!.makeDelete!({versionId:row.id});
  };
  const useFusion = async (row:MakeVersion) => {writeDraft({...draftRef.current,remix:{a:row.sources[0].fileKey,b:row.sources.slice(1).map(source=>source.fileKey)}});changePrefs({remixMode:'fusion'});await save.current;await deleteVersion(row);await reload();setTab('all');say('那两条放进双文案融合了，点“开始混剪”继续');};
  const pickCandidates = library.filter(item => !item.missing && (filter !== "mine" || !!item.videoId && !item.published) && (filter !== "pub" || item.published) && (filter !== "external" || !item.videoId) && !(pick === "b" && a?.videoId && item.videoId && a.product && item.product !== a.product));
  const dayDone=activeDate?.done||[];
  const selectedRows = (page==='dedup'?dayDone:rows).filter(row => selected.includes(row.id));
  const selectRows=(ids:string[])=>{
    if(batchRequest.current||requestedDay.current)return;
    setSelected(ids);
    if(page==='dedup'){setDay(activeDate?.date.key);setBatchDownload(undefined);}
  };
  const dateSelection=selectedRows.length?selectedRows:dayDone;
  const datePublish=dateSelection.filter(row=>!wasPublished(row));
  const batchPublish=selectedRows.filter(row=>!wasPublished(row));
  const dateBusy=busy||!!requested||readingDownload;
  const resumeDownload=async(versions:MakeVersion[])=>{
    if(!batchDownload?.versionIds){await downloadDay(versions);return;}
    const byId=new Map(state.versions.map(row=>[row.id,row]));
    await downloadDay(batchDownload.versionIds.flatMap(id=>{const row=byId.get(id);return row?[row]:[];}));
  };
  const makeDownloadModel=(versions:MakeVersion[]):DownloadModel=>({
    supported:!!host?.makeDownload,canOpen:!!host?.openDownloadFolder&&!!batchDownload?.folderPath,
    folderPath:batchDownload?.folderPath||folderPath,knownProgress:!!host?.makeDownloadDetailed,
    phase:batchDownload?.phase==='error'?'stop':batchDownload?.phase||'idle',running:!!downloadingBatch,stopping:!!batchDownload?.stopping,
    done:batchDownload?.results.length||0,total:batchDownload?.total||0,count:versions.length,
    results:batchDownload?.results||[],resultSummary:batchDownload?.summary,disabled:dateBusy||waitingForBatch,
    download:()=>void act(()=>downloadDay(versions)),changeFolder:changeDownloadFolder,
    stop:host?.makeDownloadDetailed&&host.makeDownloadStop?stopDownload:undefined,resume:()=>void act(()=>resumeDownload(versions)),
    open:openDownload,jump:jumpToMissing,
  });
  const finishDate=()=>{
    if(!requestedDay.current)return;
    setDay(requestedDay.current);requestedDay.current=undefined;setRequested(undefined);
  };
  const pickDate=(key:string,animate:boolean)=>{
    if(key===activeDate?.date.key&&!requestedDay.current||batchRequest.current)return;
    setSelected([]);setBatchDownload(undefined);
    requestedDay.current=key;setRequested(key);
    if(!animate)finishDate();
  };
  const title = page === "dedup" ? "去重" : "混剪", date = new Intl.DateTimeFormat("zh-CN", {timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "short"}).format(clock);
  const unavailable=workspace&&(!host?.makeState?'更新好麦后能用':workspace.config.enableMake!==true?'混剪去重还没开通':'');
  if(unavailable)return <><style nonce={webStyleNonce}>{css}</style><div className={"hb make-page"+(theme==='dark'?' theme-dark':'')}><header className="top"><TopNav items={nav.filter(item=>!['remix','dedup'].includes(item.id)).map(item=>({...item,cls:''}))}/></header><main className="wrap"><p role="status">{unavailable}</p></main></div></>;
  const slot=(item:MakeSource|undefined,label:string,onClick:()=>void,caption?:string)=><button data-perf="choose-folder" className="slot" onClick={onClick}><span className={'im'+(!item||item.missing?' vacant':'')}>{item&&!item.missing?(item.img?<CoverImage src={item.img} alt={item.product}/>:null):item?.missing?'找不到':'+'}{label&&<span className="k">{label}</span>}</span><small title={item?.filename}>{item?.missing?'原片找不到了，重新挑一条':caption|| (item?(workspace?.items||[]).find((value:any)=>value.fileKey===item.fileKey)?.account||item.filename:'放一条')}</small></button>;
  return <><style nonce={webStyleNonce}>{css}</style><div className={"hb make-page" + (page==="dedup"?" dedup-page":"") + (theme === "dark" ? " theme-dark" : "")}
    data-download-running={downloadingBatch||undefined}>
    <div className="gridbg" aria-hidden /><div className="frame" aria-hidden><i className="a"/><i className="b"/><i className="c"/><i className="d"/></div>
    <header className="top"><div className={"logo" + (active.length ? " busy" : "")}><svg width="22" height="22" viewBox="0 0 20 20" aria-hidden><rect x="1" y="7" width="4" height="7" rx="2" fill="var(--ink)"/><rect x="8" y="2" width="4" height="16" rx="2" fill="var(--ink)"/><rect x="15" y="5" width="4" height="10" rx="2" fill="var(--gold)"/></svg><div><b>好麦</b><small>{user.groupName || "爆发组"}</small></div></div>
      <TopNav items={nav} beforeNavigate={()=>save.current.catch(()=>{})}/>
      <div className="right">{active.length > 0 && <span className="lamp"><i/>正在做 {active.length} 条</span>}<div className="clock"><b>{new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(clock)}</b><span>{date}</span></div><button className="me me-button" type="button" onClick={openMe} aria-label="我的账号"><Avatar user={user}/><span>{user.name}</span></button></div></header>
    <main className="wrap">{prefsError&&<p role="alert">{prefsError} <button className="sub" disabled={prefsReading} onClick={()=>void loadPrefs()}>再试一次</button></p>}{stateError&&<p role="alert">{stateError} <button className="sub" onClick={()=>void loadState()}>再读一次</button></p>}{state.restored&&!restoreDismissed&&<div role="status" style={{margin:'0 0 24px',padding:'14px 18px',border:'1px solid var(--line)',display:'flex',justifyContent:'space-between',gap:16}}><span>上次放好的片子和列表都在，没做完的排队从头做。</span><button className="ghost" onClick={()=>setRestoreDismissed(true)}>知道了</button></div>}<section className="hero"><motion.div className="up"><span className="tagline">{title} · 今天</span><div className="big"><b>{String(done.length).padStart(2,"0")}</b><i aria-hidden/></div><p className="headline">{page === "dedup" ? "份做好了，" : "版做好了，"}<span>都在“可以发”</span></p><div className="meta">{[["正在做",active.length,"work"],["好了",done.length,"done"],page === "dedup" ? ["在发布单里",done.filter(row=>inList(row)).length,"done"] : ["没做成",failed.length,"failed"]].map(([label,n,key]) => <button key={label} onClick={() => setDateTab(String(key))}><span>{label}</span><b>{n}</b></button>)}</div></motion.div>
      <LogoPet page={page} data={{scope:user.id,loaded:!!state.versions.length||!stateError,connection:stateError?'offline':'',versions:rows,count:done.filter(row=>row.completedAt&&logoDay(row.completedAt)===logoDay(clock)).length}} caption={active[0] ? "正在做 · " + active[0].product + " · 一次做一条" : "做好的都在“可以发”"}/>
      <div className="rundown up" onDragOver={event => event.preventDefault()} onDrop={event => {event.preventDefault();void act(() => dropped([...event.dataTransfer.files]));}}><div className="rd-h"><b>{title}</b><span>{page === "dedup" ? `放了 ${inputs.length} 条 · 最多 20 条` : "同一个产品的口播"}</span></div>
        {readingSources&&<p className="rd-sub" role="status">正在读片子，片子多要等一会</p>}
        {!host?.makeState ? <><div className="rd-next">请在新版好麦里打开</div><p className="rd-sub">片子在自己的电脑上做。</p></> : resource && !resource.ready ? <><div className="rd-next">先下好要用的东西</div><div className="rd-sub">{resource.downloadBytes ? `要用的东西一共 ${megabytes(resource.downloadBytes)} MB，只下这一次。` : "正在查看资源清单"}</div><div className="rd-bar"><span style={{width:resource.percent+"%"}}/></div><div className="rd-sub">{resource.downloadBytes?`已下 ${megabytes(resource.downloadedBytes)} / ${megabytes(resource.downloadBytes)} MB${remainingMinutes?` · 约还要 ${remainingMinutes} 分钟`:''}`:resource.message}</div>{resourceNotice&&<div className="rd-sub" role="status">{resourceNotice}</div>}<p className="rd-sub">可以先去别的页，切走也接着下；关掉好麦，下次打开接着下</p>{retryResources&&<><div className="rd-sub">{resource.message}</div><button className="sub" onClick={() => void ensureResources(requiredKinds,true).catch(error=>say(error.message))}>再试一次</button></>}{packPicker}</> : <>
        {page === "dedup" ? <><div className="rd-list">{inputs.slice(0,4).map(item => <div className="rd-row" key={item.fileKey}><span>{item.missing?'原片找不到了，重新挑一条':item.product}<small>{item.filename}{(item as any).durationUnknown?'':' · '+duration(item.duration)}</small></span><button className="x2" aria-label={"去掉"+item.filename} onClick={() => writeDraft({...draftRef.current,dedup:{...draftRef.current.dedup,items:inputs.filter(other => other.fileKey!==item.fileKey).map(item=>({fileKey:item.fileKey}))}})}>×</button></div>)}</div>{inputs.length>4 && <div className="rd-more">还有 {inputs.length-4} 条</div>}{!inputs.length && <><div className="rd-next small" style={{fontSize:16,fontWeight:400,color:'rgba(255,255,255,.5)'}}>还没放片子</div><p className="rd-sub">点‘挑片子’从工作台里挑，或者把视频拖到这里</p></>}{packPicker}<div className="rd-opt"><span>每条做几份<small>每份换一套装饰，发到不同的号</small></span><div className="mini" role="group" aria-label="每条做几份">{[1,2,3].map(n => <button key={n} className={prefs.dedupCopies===n?"on":""} disabled={!prefsLoaded} onClick={() => changePrefs({dedupCopies:n})}>{n} 份</button>)}</div></div>
          {trafficSupported && <div className="rd-opt">
            <span>这批片子<small>流量视频不带货、不挂车，进“可以发”后不用选产品</small></span>
            <div className="mini" role="group" aria-label="这批片子">
              <button className={!dedupTraffic ? "on" : ""} aria-pressed={!dedupTraffic} disabled={!prefsLoaded} onClick={() => changePrefs({dedupTraffic: false})}>带货</button>
              <button className={dedupTraffic ? "on" : ""} aria-pressed={dedupTraffic} disabled={!prefsLoaded} onClick={() => changePrefs({dedupTraffic: true})}>流量视频</button>
            </div>
          </div>}
          {packSupported ? <DedupPackDescription pack={dedupPack} /> : <p className="rd-sub">加上下两条装饰边，轻微调色、变速，原片不动。装饰用10 月 7 日那套，9 种轮着用。</p>}</> : <><div className="mini">{[["interleave","同文案交错"],["fusion","双文案融合"]].map(([mode,label]) => <button key={mode} className={prefs.remixMode===mode?"on":""} disabled={!prefsLoaded} onClick={() => {changePrefs({remixMode:mode as MakePrefs['remixMode']});if(mode==='interleave'&&bs.length>1)writeDraft({...draftRef.current,remix:{...draftRef.current.remix,b:bs.slice(0,1).map(item=>item.fileKey)}});}}>{label}</button>)}</div><div className="slots">{slot(a,"A",()=>openPick("a"),prefs.remixMode==='fusion'?'主视频':undefined)}{prefs.remixMode==='fusion'?<i aria-hidden style={{height:72,borderLeft:'1px solid rgba(255,255,255,.2)',margin:'0 4px'}}/>:<span className="swap">⇄</span>}{bs.map((item,index) => <span className="bwrap" key={item.fileKey}>{slot(item,"B"+(index+1),()=>openPick("b"))}<button className="rm" onClick={() => writeDraft({...draftRef.current,remix:{...draftRef.current.remix,b:bs.filter(other=>other.fileKey!==item.fileKey).map(item=>item.fileKey)}})}>×</button></span>)}{bs.length<(prefs.remixMode==="fusion"?5:1)&&slot(undefined,prefs.remixMode==='fusion'?'':'B',()=>openPick('b'),prefs.remixMode==='fusion'?'加 B':undefined)}</div>{prefs.remixMode==="interleave"&&<div className="rd-opt"><span>做几版<small>几版轮流用A、B开头</small></span><div className="mini">{[1,2,3].map(n=><button key={n} className={prefs.remixVersions===n?"on":""} disabled={!prefsLoaded} onClick={()=>changePrefs({remixVersions:n})}>{n} 版</button>)}</div></div>}<div className="rd-opt"><span>每版换一套装饰<small>顺手去重：加边条、轻微调色变速</small></span><button className={"tg"+(!prefs.remixDeco?" off":"")} aria-label="每版换一套装饰" aria-pressed={prefs.remixDeco} disabled={!prefsLoaded} onClick={()=>changePrefs({remixDeco:!prefs.remixDeco})}/></div><p className="rd-sub">{prefs.remixMode==="interleave"?"两条说的是同一篇文案，按句轮流换画面。不调模型，不花钱。":"A的开头和主线不动，把B的好句子换进来。每条B配A出一版。"}</p></>}
        <div className="rd-acts"><button data-perf="generate" disabled={!prefsLoaded} className={"pgo"+(!available||page==="dedup"&&(!inputs.length||inputs.some(item=>item.missing))||page==="remix"&&(!a||!bs.length||[a,...bs].some(item=>item?.missing))?" off":"")} onClick={start}>开始{title} · {dedupTraffic ? "流量视频 " : ""}{page==="dedup"?inputs.length*prefs.dedupCopies:(prefs.remixMode==="fusion"?bs.length:prefs.remixVersions)} {page==="dedup"?"份":"版"}</button><button data-perf="choose-folder" className="sub" onClick={()=>page==='dedup'?openPick('dedup'):writeDraft({...draftRef.current,remix:{a:undefined,b:[]}})}>{page==='dedup'?'挑片子':'清空'}</button></div></>}
      </div></section>
      <div className="reelbar"><div className="tabs" role="tablist">{[["all","全部",rows.length],["work","正在做",active.length],["done","好了",done.length],["failed","没做成",failed.length]].map(([key,label,n])=><button key={key} className={"tab"+(tab===key?" on":"")} role="tab" aria-selected={tab===key} disabled={page==="dedup"&&downloadingBatch} onClick={()=>setDateTab(String(key))}>{label}<em>{n}</em></button>)}</div><div className="tools"><span>做好的自动进“可以发”。发出去 {state.retention?.publishedDays||7} 天、没发 {state.retention?.unpublishedDays||14} 天后自动删成片，原片不动</span></div></div>
      {waitingForBatch&&page==='dedup'&&<p role="status">{legacyWait}</p>}
      {activeDate&&<DraftDateFolders model={{kind:'dedup',dates:dateFolders,
        active:activeDate.date.key,requested,locked:downloadingBatch,arrivals:noArrivals,pick:pickDate,finish:finishDate,
        controls:dayDone.length?<><DaySelect selected={selectedRows.length} all={selectedRows.length===dayDone.length}
          disabled={dateBusy} toggle={()=>selectRows(selectedRows.length===dayDone.length?[]:dayDone.map(row=>row.id))}/>
          <span className="pub-date-selection">{selectedRows.length?'已选 '+selectedRows.length+' 份':'没选 · 就是这天做好的 '+dayDone.length+' 份'}
            {activeDate.date.summary&&' · '+activeDate.date.summary}</span>
          <span className="pub-date-actions"><DownloadControls model={makeDownloadModel(dateSelection)} unit="份"/>
            <button className="bp sm" type="button" disabled={dateBusy||!datePublish.length} onClick={()=>void act(async()=>{await add(datePublish);setBatchDownload(undefined);})}>加进发布单（{datePublish.length}）</button></span>
        </>:<span className="pub-date-selection">这天还没有做好的{activeDate.date.summary&&' · '+activeDate.date.summary}</span>,
      }}/>}
      <div className="reel" ref={reel}>{visible.map((row,index)=>{
        const outcome=downloadOutcomes.get(row.id);
        const current=downloadingBatch&&batchDownload?.current===row.id;
        return <article className={"card"+(working(row)?" busy":"")+(selected.includes(row.id)?" sel":"")} key={row.id} data-video-id={page==="dedup"?row.id:undefined} data-draft-day={activeDate?.date.key} data-download-failed={outcome&&!outcome.ok||undefined} style={{animationDelay:index*80+"ms"}} onMouseEnter={()=>{if(reducedMotion||row.status!=="done")return;setHover(row.id);if(!hoverUrls[row.id])void host?.makePreview?.({versionId:row.id}).then(result=>{if(alive.current)setHoverUrls(old=>({...old,[row.id]:result.url}));}).catch(()=>{});}} onMouseLeave={()=>setHover(null)}><div className="cw"><button className="shot" aria-label={"看"+row.product} onClick={()=>row.status==="done"&&void act(()=>showPreview(row))} onMouseMove={event=>{if(reducedMotion)return;const video=event.currentTarget.querySelector("video");if(video?.duration){const rect=event.currentTarget.getBoundingClientRect();video.currentTime=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width))*video.duration;}}}>
        {row.status==="done" ? <>{!reducedMotion&&hover===row.id&&hoverUrls[row.id]?<ManagedVideo src={hoverUrls[row.id]} poster={row.cover} muted autoPlay playsInline/>:<img loading={host?.makeStateView?"lazy":undefined} src={row.cover} alt={row.product+"第一帧"}/>}<span className="dur">{duration(row.duration)}</span>{host?.isMock&&<><span className={"deco t s"+row.decoration}/><span className={"deco b s"+row.decoration}/></>}</> : <span className={"eqbox"+(row.status==="queued"?" quiet":"")}>{row.status==="failed"?<><b>没做成</b><span className="why">{row.message}</span></>:<><span className="eqbars" aria-hidden>{[40,75,100,65,35].map((height,index)=><span key={index} style={{height:height+"%"}}/>)}</span><span>{row.status==="queued"?(row.mode==="fusion"&&row.message===fusionPlanningWait?fusionPlanningWait:row.redo?"上次没做完，排队重做":row.ahead?`排队，前面还有 ${row.ahead} 条`:"排队，马上开始"):`${row.message} ${row.percent}%`}</span><span className="thin"><span style={{width:row.percent+"%"}}/></span></>}</span>}
        <span className="src">{row.line==="dedup"?`第 ${row.version} 份`:(row.mode==="fusion"?"融合":"交错")+` · 第 ${row.version} 版`}</span></button>{row.status==="done"&&<button className={"chk"+(selected.includes(row.id)?" on":"")} aria-label={"选"+row.product} aria-pressed={selected.includes(row.id)} disabled={page==="dedup"&&dateBusy}
          onClick={()=>selectRows(selected.includes(row.id)?selected.filter(id=>id!==row.id):[...selected,row.id])}><Check/></button>}
          {page==="dedup"&&row.status==="done"&&<DownloadCardResult result={outcome} current={!!current} disabled={dateBusy||downloadingBatch||!(outcome?.code==="missing"?host?.makeAgain:host?.makeDownload)} retryLabel={outcome?.code==="missing"?"重新做一份":"再下"} retry={()=>void act(()=>outcome?.code==="missing"?redoMissing(row):retryDownloadItem(row))}/>}</div><div className="cap"><b>{row.product}</b><span className="acct"><span className="nm">原片 {row.sources.map(source=>source.filename).join(" + ")}</span></span>{row.expiresInDays!==undefined&&<span className="note">没发，{row.expiresInDays} 天后自动删</span>}<span className="vnote">{row.traffic && "流量视频 · "}{row.line==="remix"&&row.opening?row.opening+" 开头 · ":""}{row.decoration?(row.line==="dedup"?dedupDecorationLabel(row.decoration):"装饰 方案 "+row.decoration):"没有加装饰"}</span></div><div className="hacts"><button className="ghost make-delete" disabled={busy||working(row)||!recycleSupported} title={working(row)?"这条还在做，先停下再删":!recycleSupported?"更新好麦后可放进回收站":""} onClick={()=>setDeleting(row)}>删除</button>{row.status==="done"?<><button className={inList(row)||wasPublished(row)?"bs inlist":"bp sm"} disabled={wasPublished(row)} onClick={()=>void act(()=>add([row]))}>{wasPublished(row)?"已发过":inList(row)?"在发布单里":"加进发布单"}</button><button data-perf="download" className="bs" onClick={()=>void act(()=>download([row]))}>{row.downloadedTo?"已下":"下载"}</button></>:row.status==="failed"?<><button className="bp sm" onClick={()=>row.line==='remix'&&row.message.includes('不是同一篇')?void act(()=>useFusion(row)):row.message.includes('找不到')?(row.line==='remix'?reselect(row):openPick('dedup')):void act(()=>again(row))}>{row.line==='remix'&&row.message.includes('不是同一篇')?'换成融合':row.message.includes('找不到')?'重新放':'再试一次'}</button></>:<button className="bs" onClick={()=>void act(async()=>{await host?.makeCancel?.({jobId:row.jobId,versionId:row.id});await reload();})}>停下</button>}</div></article>;})}{!visible.length&&<p className="empty">{tab==="all"?`还没${title}过，在右上角挑片子`:"这里还没有"}<i className="gdot"/></p>}</div>
    </main>
    {pick&&<PrototypeModal title="挑片子" onClose={()=>setPick(null)}><div className="sheet" onClick={event=>event.stopPropagation()}><div className="sh-hd"><div><h2>{pick==="dedup"?"挑要去重的片子":pick==="a"?"挑主视频A":"挑补充视频B"}</h2><p>{pick==="dedup"?(dedupTraffic?"一次最多 20 条":"我们自己的口播，一次最多 20 条"):"同一个产品的口播，A、B不能是同一条"}</p></div><button className="x" aria-label="关闭" onClick={()=>setPick(null)}>×</button></div><div className="sh-bd">{readingSources&&<p role="status">正在读片子，片子多要等一会</p>}<div className="mini">{[["all","全部"],["mine","可以发"],["pub","已发"],["external","拖进来的"]].map(([key,label])=><button key={key} className={filter===key?"on":""} onClick={()=>setFilter(key)}>{label}</button>)}</div><div className="pgrid">{pickCandidates.map(item=><button className={"pk"+(pickKeys.includes(item.fileKey)?" on":"")+(pick==="b"&&a?.fileKey===item.fileKey?" dis":"")} key={item.fileKey} onClick={()=>choose(item.fileKey)} aria-pressed={pickKeys.includes(item.fileKey)}><span className="im">{item.img&&<CoverImage src={item.img} alt=""/>}<span className="ck"><Check/></span>{!item.durationUnknown&&<span className="tagx">{duration(item.duration)}</span>}</span><b>{item.product}</b><span>{item.account||item.filename}</span><span>{item.published?"已发":item.videoId?"可以发":"拖进来的"}</span></button>)}</div><button className="drop" onClick={()=>void act(()=>dropped())} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();void act(()=>dropped([...event.dataTransfer.files]));}}><b>从电脑上拖进来</b><span>也可以点这里选文件，可以拖一个文件夹</span></button><button className="bs sm" style={{marginTop:12}} onClick={()=>void act(()=>dropped(undefined,true))}>选文件夹</button></div><div className="sh-ft"><span className="ft-l" style={{maxWidth:'70%',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{pick!=='dedup'&&(pick==='a'||prefs.remixMode==='interleave')&&pickKeys.length?'已选：'+(source(pickKeys[0])?.filename||'这一条'):'已选 '+pickKeys.length+' 条'}</span><button className="bp sm" onClick={()=>{if(!pickKeys.length){say("先点一条");return;}if(pick==="dedup")writeDraft({...draftRef.current,dedup:{...draftRef.current.dedup,items:pickKeys.map(fileKey=>({fileKey}))}});else writeDraft({...draftRef.current,remix:{...draftRef.current.remix,...(pick==="a"?{a:pickKeys[0]}:{b:pickKeys})}});setPick(null);}}>放进去</button></div></div></PrototypeModal>}
    {preview&&<PrototypeModal title="预览" onClose={()=>setPreview(null)}><div className="sheet" onClick={event=>event.stopPropagation()}><div className="pv"><div className="pvv"><ManagedVideo ref={previewVideo} src={previewUrl} poster={preview.cover} controls autoPlay playsInline/></div><div className="pv-r"><div style={{display:"flex",justifyContent:"space-between"}}><div><h2>{preview.product}</h2><span className="acct">{page==='remix'?(preview.mode==='fusion'?'双文案融合 · ':'同文案交错 · '):''}第 {preview.version} {page==='dedup'?'份':'版'} · {duration(preview.duration)}</span></div><button className="x" aria-label="关闭" onClick={()=>setPreview(null)}>×</button></div><div className="lbl"><b>{page==="dedup"?"这一份改了什么":"这一版的台词"}</b></div>{page==="dedup"?<dl className="kv"><dt>装饰</dt><dd><DedupDecorationPreview decoration={preview.decoration} /></dd><dt>画面</dt><dd>轻微放大、调色，不镜像</dd><dt>速度</dt><dd>轻微快慢变化，音高不变</dd><dt>文件信息</dt><dd>抹掉了</dd><dt>原片</dt><dd>没动，还在原来的地方</dd></dl>:<><p className="note" style={{margin:'8px 0 12px'}}>共 {lines.length} 句 · 换了 {lines.filter((line,index)=>index>0&&line.source!==lines[index-1].source).length} 次 · {preview.opening||lines[0]?.source||'A'} 开头 · {preview.decoration?'装饰 方案 '+preview.decoration:'没有加装饰'}</p><div className="lines">{lines.map((line,index)=><button className="ln" style={{width:"100%",border:0,borderBottom:"1px solid var(--line)",textAlign:"left",background:"transparent",font:"inherit",color:"inherit"}} key={index} onClick={()=>{if(previewVideo.current)previewVideo.current.currentTime=line.start;}}><i className={"ab "+line.source.toLowerCase()}>{line.source}</i><span>{line.text}</span><em>{duration(line.start)}</em></button>)}</div></>}<span className="note">存在 {preview.outputPath}<br/>{preview.managedCopy?'这是下载副本，由你自己保管，自动清理不删它':<>发出去 {state.retention?.publishedDays||7} 天后自动删，没发 {state.retention?.unpublishedDays||14} 天后自动删</>}</span><div className="pv-acts"><button className="bp" onClick={()=>void act(()=>add([preview]))}>加进发布单</button><button data-perf="download" className="bs" onClick={()=>void act(()=>download([preview]))}>{preview.downloadedTo?"已下载":"下载"}</button><button data-perf="make-again" className="bs" onClick={()=>void act(()=>again(preview))}>{page==="dedup"?"换一套装饰":"再出一版"}</button><button disabled={!recycleSupported} className={"ghost"+(sure?" sure":"")} style={{marginLeft:"auto"}} onClick={()=>setDeleting(preview)}>{sure?"确定删掉？":preview.managedCopy?'从列表拿掉':page==="dedup"?"删掉这一份":"删掉这一版"}</button></div></div></div></div></PrototypeModal>}
    {!!selectedRows.length&&!pick&&!preview&&(page==='dedup'?
      <div className="batch dedup-batch" role="region" aria-label="已选的片子">
        <span className="t">已选 {selectedRows.length} 份</span>
        <DownloadControls model={makeDownloadModel(selectedRows)} unit="份"/>
        <button className="ghost dedup-batch-cancel" disabled={dateBusy} onClick={()=>selectRows([])}>取消</button>
        <button className="bp sm light" disabled={dateBusy||!batchPublish.length} onClick={()=>void act(async()=>{await add(batchPublish);setBatchDownload(undefined);})}>加进发布单</button>
      </div>:
      <div className="batch"><span className="t">已选 {selected.length} 版</span><span className="m">下到 {folderPath||"第一次下载时选"} · <button className="blink" onClick={changeDownloadFolder}>换文件夹</button></span><button className="ghost" onClick={()=>setSelected([])}>取消</button><button className="bs" onClick={()=>void act(()=>download(selectedRows))}>下载</button><button className="bp sm light" onClick={()=>void act(()=>add(selectedRows))}>加进发布单</button></div>)}
    {deleting&&<PrototypeModal title="删除这一版" onClose={()=>setDeleting(null)}>
      <div className="sheet" role="dialog" aria-label="删除做片版本" onClick={e=>e.stopPropagation()} style={{padding:24,maxWidth:520}}>
        <h2>删除“{deleting.product.slice(0,10)}”这一{deleting.line==='dedup'?'份':'版'}？</h2>
        <p>{deleting.managedCopy?'从本机列表拿掉这条记录，下载副本由你保管。':host?.capabilities?.shareDelete===1
          ?'本机的进回收站，共享盘上的进共享盘回收站，3 天内能找回。原片保留。'
          :'会尝试把成片移到回收站，原片保留。'}</p>
        <div className="hacts">
          <button className="bs" disabled={busy} onClick={()=>setDeleting(null)}>取消</button>
          <button className="bp sm" disabled={busy} onClick={()=>void act(async()=>{
            if(!recycleSupported)throw Error('先更新好麦再删除');
            const result=await deleteVersion(deleting);
            setSelected(old=>old.filter(id=>id!==deleting.id));
            setPreview(null);setDeleting(null);
            await reload();
            say(result?.shared===true?'已删除，进了共享盘回收站，3 天内能找回':'已删除这一版');
          })}>确认删除</button>
        </div>
      </div>
    </PrototypeModal>}
    {toast&&<div className={"toast"+(toast.pack?" dedup-pack-toast":"")} role="status">{toast.message}</div>}
  </div></>;
}
