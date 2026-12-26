import * as Dialog from '@radix-ui/react-dialog';
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {qihaoBeijingDay,QIHAO_PREVIEW_SHORT_EDGE,QIHAO_PREVIEW_VIDEO_KBPS,type QihaoBridge,type QihaoPublication,type QihaoSource,type QihaoTalent} from '../../../shared/core/qihao';
import {shareLinks} from '../../../shared/extract';

const DAY=86_400_000;
const fmt=(n:number)=>n.toLocaleString('en-US');
export const qihaoShortName=(name:string,talent:string)=>name.startsWith(talent)?name.slice(talent.length)||name:name;
export const qihaoTimeLabel=(at:number)=>new Date(at+28_800_000).toISOString().slice(11,16);
const dateLabel=(at:number)=>{const d=new Date(at+28_800_000);return (d.getUTCMonth()+1)+'.'+d.getUTCDate();};
const likes=(n:number)=>n<10000?fmt(n):Math.round(n/1000)/10+' 万';
const lowQuality=(s:QihaoSource)=>s.status==='ready'&&s.reason==='画质不够，不排';
function qualityReason(s:QihaoSource){
  const edge=Math.min(s.width??0,s.height??0);
  if(edge&&edge<QIHAO_PREVIEW_SHORT_EDGE)return edge+'P，不够 '+QIHAO_PREVIEW_SHORT_EDGE+'P';
  if(s.videoKbps!=null&&s.videoKbps<QIHAO_PREVIEW_VIDEO_KBPS)return s.videoKbps+' kbps，不够 '+QIHAO_PREVIEW_VIDEO_KBPS+' kbps';
  return '';
}
const repeatsToday=(s:QihaoSource,day:number)=>s.publications.some(p=>p.day===day&&p.isRepeat);

export function qihaoProgressStore(){
  const values=new Map<string,number>(),listeners=new Map<string,Set<()=>void>>();
  return {
    get:(id:string)=>values.get(id),
    set(id:string,percent:number){
      if(!Number.isFinite(percent)||percent<0||percent>100||percent<=(values.get(id)??-1))return;
      values.set(id,Math.round(percent));
      for(const listener of listeners.get(id)??[])listener();
    },
    subscribe(id:string,listener:()=>void){
      const group=listeners.get(id)??new Set();
      listeners.set(id,group);group.add(listener);
      return ()=>{group.delete(listener);if(!group.size)listeners.delete(id);};
    },
    clearFinished(pending:Set<string>){
      for(const id of values.keys())if(!pending.has(id)&&!listeners.has(id))values.delete(id);
    },
  };
}
type ProgressStore=ReturnType<typeof qihaoProgressStore>;

export function QihaoBattery({talent:t,repeatDays}:{talent:QihaoTalent;repeatDays:number}){
  const full=t.freshDaysLeft>=7,low=t.freshDaysLeft<=2;
  const needs='这周还要加 '+Math.max(0,14-t.newThisWeek)+' 条';
  const label=t.repeating?'没发过的用完了':full?'够排一周以上':'还够排 '+t.freshDaysLeft+' 天';
  const hint=t.repeating?'在重发满 '+repeatDays+' 天的旧片 · '+needs:
    full?'':low?needs:t.firstShortAccount?qihaoShortName(t.firstShortAccount,t.name)+'最先断，该加片了':'';
  return <div className="qi-battery">
    <span className="qi-battery-cells" aria-hidden="true">{Array.from({length:7},(_,i)=><i key={i} className={i<t.freshDaysLeft?'on':''}/>)}</span>
    <b className={t.repeating||low?'qi-stock-low':''}>{label}</b>{hint&&<span>{hint}</span>}
  </div>;
}

type AddSources=NonNullable<QihaoBridge['addSources']>;
type ImportInput=Pick<Parameters<AddSources>[0],'text'|'files'>;
function ImportForm({close,submit,batch}:{close:()=>void;submit:(input:ImportInput)=>ReturnType<AddSources>;batch:QihaoSource[]}){
  const [text,setText]=useState(''),[files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[hover,setHover]=useState(false);
  const picker=useRef<HTMLInputElement>(null),submitting=useRef(false);
  const count=shareLinks(text).filter(link=>link.platform).length+files.length;
  const downloading=batch.filter(s=>s.status==='downloading').length,failed=batch.filter(s=>s.status==='failed'||lowQuality(s)).length;
  const done=batch.length-downloading-failed;
  async function collect(){
    if(submitting.current||!count||count>100)return;
    submitting.current=true;setBusy(true);setError('');
    try{
      const result=await submit({text,files});
      setText('');setFiles([]);setError(result.ignored?'有 '+result.ignored+' 条链接没认出来':'');
    }catch(err){setError((err as Error).message);}
    finally{submitting.current=false;setBusy(false);}
  }
  return <form className="qi-add rundown" onSubmit={e=>{e.preventDefault();void collect();}}>
    <div className="qi-add-fields">
      <div className="qi-add-links"><div className="rd-h"><b>粘分享链接</b><span>抖音、视频号 · 一行一条 · 最多 100 条</span></div>
        <textarea className="rd-ta" aria-label="分享链接" placeholder="把分享文字整段贴进来，好几段也行"
          value={text} maxLength={50000} onChange={e=>setText(e.target.value)}/></div>
      <input ref={picker} type="file" hidden multiple accept="video/*,.mp4,.mov,.mkv,.avi,.m4v,.webm"
        onChange={e=>{setFiles(Array.from(e.currentTarget.files||[]));e.currentTarget.value='';}}/>
      <button type="button" className={'qi-drop drop'+(hover?' qi-drop-hover':'')} disabled={busy}
        onClick={()=>picker.current?.click()} onDragOver={e=>{e.preventDefault();setHover(true);}}
        onDragLeave={()=>setHover(false)} onDrop={e=>{e.preventDefault();setHover(false);setFiles(Array.from(e.dataTransfer.files));}}>
        <b>拖原片</b><span>{files.length?'已选 '+files.length+' 条原片':'把视频原片拖进来，或点这里选'}</span>
      </button>
    </div>
    <div className="qi-add-footer">
      <small role="status">{error||(count>100?'一次最多加 100 条片源':batch.length?
        '收了 '+batch.length+' 条：下载中 '+downloading+' · 好了 '+done+' · 失败 '+failed:'')}</small>
      <button type="button" className="qi-link" onClick={close}>收起</button>
      <button type="submit" className="qi-collect" disabled={busy||!count||count>100}>{busy?'正在登记…':'收进片库（'+count+'）'}</button>
    </div>
  </form>;
}

function PublicationLine({item:p,day}:{item:QihaoPublication;day:number}){
  const period=p.period?'晚':'早';
  const when=(p.day===day?'今天':dateLabel(p.day)+' ')+period;
  return <div className={p.isRepeat?'qi-publication-repeat':undefined}>
    {when} · {p.isRepeat&&'重发 · '}
    {p.status==='scheduled'?'到点发':p.status==='unpublished'?'还没发':<>
      {p.day===day?'发了':'发过'} · {p.reading?'读数中':<>播放 {p.plays===null?'—':<b>{fmt(p.plays)}</b>}</>}
    </>}
  </div>;
}

type SelectedFilm={id:string;anchor:HTMLElement};
function PublicationCard({s,t,day,repeatDays,selected,close}:{s:QihaoSource;t:QihaoTalent;day:number;repeatDays:number;
  selected:SelectedFilm;close:()=>void}){
  const card=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    function position(){
      if(!card.current)return;
      const anchor=selected.anchor.getBoundingClientRect(),panel=card.current;
      const side=anchor.right+12,width=panel.offsetWidth,height=panel.offsetHeight;
      panel.style.left=Math.max(10,side+width+10<=innerWidth?side:anchor.left-width-12>=10?anchor.left-width-12:innerWidth-width-10)+'px';
      panel.style.top=Math.max(10,Math.min(anchor.top,innerHeight-height-10))+'px';
    }
    position();
    const observer=new ResizeObserver(position);
    if(card.current)observer.observe(card.current);
    window.addEventListener('resize',position);
    return ()=>{observer.disconnect();window.removeEventListener('resize',position);};
  },[selected]);
  const byAccount=new Map<string,QihaoPublication[]>();
  for(const row of s.publications){
    const entries=byAccount.get(row.accountId);
    if(entries)entries.push(row);else byAccount.set(row.accountId,[row]);
  }
  return <Dialog.Root open onOpenChange={open=>{if(!open)close();}}>
    <Dialog.Portal container={selected.anchor.closest<HTMLElement>('.qihao-page')}>
      <Dialog.Overlay className="qi-film-overlay"/>
      <Dialog.Content ref={card} className="qi-film-popup" onCloseAutoFocus={event=>{event.preventDefault();selected.anchor.focus();}}
        aria-describedby={undefined}>
        <header className="qi-film-popup-head">
          <div className="qi-thumb">{s.coverUrl&&s.status!=='failed'&&s.status!=='downloading'&&
            <img src={s.coverUrl} alt="" loading="lazy" decoding="async"/>}</div>
          <div><Dialog.Title>{dateLabel(s.createdAt)} 加的{s.addedBy.name&&' · '+s.addedBy.name+'加的'}</Dialog.Title>
            {s.likes!==null&&<div className="qi-muted">♥ {likes(s.likes)}</div>}
            {s.restUntil!==null&&<div className="qi-muted">歇到 {dateLabel(s.restUntil)}</div>}
            {lowQuality(s)&&<div className="qi-muted">{qualityReason(s)||s.reason}</div>}
          </div>
          <Dialog.Close aria-label="关闭片子">×</Dialog.Close>
        </header>
        <div className="qi-film-publications">
          {t.accounts.filter(a=>a.enabled&&!a.graduated).map(a=>{
            const entries=byAccount.get(a.id)??[];
            const posted=entries.some(p=>p.status==='published');
            const pendingToday=entries.some(p=>p.day===day&&p.status!=='published');
            const name=qihaoShortName(a.name,t.name);
            return <div className={'qi-film-account'+(!entries.length?' qi-film-account-unused':'')} key={a.id}>
              <div className="qi-film-account-name"><i className={'qi-dot '+(pendingToday?'qi-dot-today':posted?'qi-dot-sent':'')}/>
                <span title={name}>{name}</span></div>
              <div>{entries.length?entries.map((row,i)=><PublicationLine key={i} item={row} day={day}/>):'还没发过'}</div>
            </div>;
          })}
        </div>
        <footer>播放是发出满 3 天读到的数 · 一个号只发一次，没新片时满 {repeatDays} 天的可以重发</footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

const FilmCard=memo(function FilmCard({s,day,accountIds,recent,progress,select,exclude}:{s:QihaoSource;day:number;
  accountIds:string[];recent:boolean;progress:ProgressStore;select:(s:SelectedFilm)=>void;exclude:(id:string)=>void}){
  const get=useCallback(()=>s.status==='downloading'?progress.get(s.id):undefined,[s.id,s.status,progress]);
  const subscribe=useCallback((listener:()=>void)=>s.status==='downloading'?progress.subscribe(s.id,listener):()=>{},[s.id,s.status,progress]);
  const percent=useSyncExternalStore(subscribe,get);
  const poor=lowQuality(s),created=qihaoBeijingDay(s.createdAt),rest=s.restUntil,repeat=repeatsToday(s,day);
  const sent=new Set(s.publications.filter(p=>p.status==='published').map(p=>p.accountId));
  const today=new Set(s.publications.filter(p=>p.day===day&&p.status!=='published').map(p=>p.accountId));
  const count=accountIds.filter(id=>sent.has(id)).length;
  const history=count?count+'/'+accountIds.length+' 号发过':'还没发过';
  const reason=poor?qualityReason(s):s.reason;
  const status=s.status==='downloading'?(percent===undefined?'下载中':'下载中 '+percent+'%'):
    s.status==='failed'?'没收进来':poor?'画质不够，不排':recent?'好了':'';
  return <div className={'qi-source'+(rest!==null||poor?' qi-resting':'')} data-qihao-arrival={s.createdAt}>
    <div className="qi-film-thumb">
      <button type="button" className="qi-thumb" data-qihao-source={s.id} aria-label={s.title||'去过哪些号'}
        onClick={e=>select({id:s.id,anchor:e.currentTarget})}>
        {s.coverUrl&&s.status!=='downloading'&&s.status!=='failed'&&<img src={s.coverUrl} alt="" loading="lazy" decoding="async"/>}
        {created===day&&s.status!=='failed'&&s.status!=='downloading'&&<span className="qi-new">新</span>}
        {rest!==null?<span className="qi-rest-text">歇到 {dateLabel(rest)}</span>:
          s.likes!==null&&<span className="qi-likes">♥ {likes(s.likes)}</span>}
        {(s.status==='downloading'||s.status==='failed')&&<span className="qi-film-placeholder">{s.title}</span>}
      </button>
      <button type="button" className="qi-exclude" aria-label="不用这条" onClick={()=>exclude(s.id)}>×</button>
    </div>
    {status&&<div className="qi-source-status" title={reason||s.title}><span>{status}</span>
      {s.status==='downloading'&&percent!==undefined&&<span className="qi-download-meter" aria-hidden="true"><i style={{transform:'scaleX('+percent/100+')'}}/></span>}
      {(poor||s.status==='failed')&&reason&&<small>{reason}</small>}
    </div>}
    {s.status!=='downloading'&&s.status!=='failed'&&<>
      <div className="qi-dots" aria-hidden="true">{accountIds.map(id=><i key={id} className={'qi-dot '+(today.has(id)?'qi-dot-today':sent.has(id)?'qi-dot-sent':'')}/>)}</div>
      <div className={'qi-sent'+(count?'':' qi-sent-none')}>{history}{repeat&&<span> · 今天重发</span>}</div>
    </>}
  </div>;
});

const arrange=(a:QihaoSource,b:QihaoSource)=>b.createdAt-a.createdAt;
type LibraryProps={
  t:QihaoTalent;groupId:string;day:number;cooldownDays:number;repeatDays:number;add?:AddSources;progress:ProgressStore;
  refresh:()=>Promise<void>;exclude:(id:string)=>void;
};
export function QihaoLibrary({eager,...props}:LibraryProps&{eager:boolean}){
  const [ready,setReady]=useState(eager),placeholder=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!placeholder.current)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();setReady(true);}
    },{rootMargin:'600px 0px'});
    observer.observe(placeholder.current);
    return ()=>observer.disconnect();
  },[ready]);
  return ready?<LibraryStrip {...props}/>:<div className="qi-library-placeholder" ref={placeholder} aria-hidden="true"/>;
}
const LibraryStrip=memo(function LibraryStrip({t,groupId,day,cooldownDays,repeatDays,add,progress,refresh,exclude}:LibraryProps){
  const [adding,setAdding]=useState(false),[expanded,setExpanded]=useState(false),[selection,setSelection]=useState<SelectedFilm>();
  const [batch,setBatch]=useState<string[]>([]),[legacyBatchAt,setLegacyBatchAt]=useState<number>();
  const ids=t.accounts.filter(a=>a.enabled&&!a.graduated).map(a=>a.id).join(',');
  const accounts=useMemo(()=>ids?ids.split(','):[],[ids]);
  const batchIds=useMemo(()=>new Set(batch),[batch]);
  const batchSources=batchIds.size||legacyBatchAt!==undefined?
    t.sources.filter(s=>batchIds.has(s.id)||(legacyBatchAt!==undefined&&s.createdAt>=legacyBatchAt)):[];
  const current=new Set(batchSources.map(s=>s.id)),inProgress=batchSources.some(s=>s.status==='downloading');
  const recent:QihaoSource[]=[],old:QihaoSource[]=[],groups=new Map<number,QihaoSource[]>();
  for(const source of t.sources.slice().sort(arrange)){
    if(source.status==='downloading'||source.status==='failed'||lowQuality(source)||inProgress&&current.has(source.id)){
      recent.push(source);continue;
    }
    const date=qihaoBeijingDay(source.createdAt);
    if(day-date>=7*DAY){old.push(source);continue;}
    const list=groups.get(date);
    if(list)list.push(source);else groups.set(date,[source]);
  }
  const sameDayRepeat=old.filter(s=>repeatsToday(s,day)).length;
  const selected=selection&&t.sources.find(s=>s.id===selection.id);
  function card(s:QihaoSource,recent=false){
    return <FilmCard key={s.id} s={s} day={day} accountIds={accounts} recent={recent} progress={progress} select={setSelection} exclude={exclude}/>;
  }
  const initial=useRef<HTMLButtonElement>(null);
  function closeImport(){setAdding(false);initial.current?.focus();}
  return <div className="qi-sources">
    <div className="qi-source-heading"><b>片库</b><span>最新加的在最前 · 一个号只发一次，发过歇 {cooldownDays} 天给下一个号 · 没新片时，满 {repeatDays} 天的可在同一个号重发</span></div>
    {adding&&add&&<ImportForm close={closeImport} batch={batchSources} submit={async input=>{
      const since=Date.now();
      const result=await add({...input,groupId,talentId:t.id});
      setBatch(result.sourceIds??[]);setLegacyBatchAt(result.sourceIds?undefined:since);
      await refresh();
      return result;
    }}/>}
    <div className="qi-strip">
      <button type="button" ref={initial} className="qi-library-tile qi-add-tile" disabled={!add} aria-expanded={adding}
        onClick={()=>setAdding(!adding)} aria-label={add?'加片子':undefined}>
        <span className="qi-plus" aria-hidden="true">＋</span><b>{add?'加片子':window.haomaiBridge?'好麦升级到新版后才能加片子':'在好麦里打开才能加片子'}</b>{add&&<small>粘链接 / 拖原片</small>}
      </button>
      {!!recent.length&&<div className="qi-film-segment"><b>刚收的</b><div className="qi-film-row">{recent.map(s=>card(s,true))}</div></div>}
      {[...groups].map(([date,sources])=><div className="qi-film-segment" key={date}>
        <b>{date===day?'今天':date===day-DAY?'昨天':dateLabel(date)+' '}加的 {sources.length} 条</b><div className="qi-film-row">{sources.map(s=>card(s))}</div>
      </div>)}
      {!!old.length&&<div className="qi-film-segment"><span aria-hidden="true">&nbsp;</span><div className="qi-film-row">
        <button type="button" className="qi-library-tile qi-old-tile" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          <b>{old.length} 条</b><span>一周前加的 {expanded?'‹':'›'}</span>{sameDayRepeat>0&&<small>今天重发 {sameDayRepeat}</small>}
        </button>{expanded&&old.map(s=>card(s))}
      </div></div>}
    </div>
    {selected&&selection&&<PublicationCard s={selected} t={t} day={day} repeatDays={repeatDays} selected={selection} close={()=>setSelection(undefined)}/>}
  </div>;
});
