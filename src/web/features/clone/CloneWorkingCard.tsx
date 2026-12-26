import type {CSSProperties} from 'react';
import {StableImage,type CloneController} from './CloneEntry';
import {mediaObjectPath} from '../../../shared/media-expiry';
import {lineChanges} from '../../utils/clone-line-diff';
import {cloneBlocked,blockedNote,cloneCancellable,BLOCKED_LABEL} from '../../utils/clone-blocked';

const stages=['拆原片','写台词','出画面','合成','做好'];

// Stage content is a bounded projection of verified uploads and actual dialogue.
// Object paths keep existing images mounted when a rolling window or signature changes.
export function CloneWorkingCard({job:j,c,progress}:{job:any;c:CloneController;progress:{index:number;fraction:(at:number)=>number}}){
 const p=j.progress||{},blocked=cloneBlocked(j),queued=j.status==='queued'&&!j.startedAt&&!blocked,failed=j.status==='failed';
 const stage=stages[progress.index]||'拆原片';
 const total=Math.max(0,Math.floor(Number(p.shotCount)||0)),done=Math.min(total,Math.max(0,Math.floor(Number(p.currentShot)||0)));
 const count=total?Math.min(total,8):8,cover=j.sourceCoverUrl||p.coverUrl,card=j.status==='running'?p.card||{}:{};
 const film=progress.index===3,frames=film?(card.frames||[]):(card.frames||[]).slice(-8);
 const filmFrames=new Map(frames.map((frame:any)=>[frame.index,frame]));
 const slots=Array.from({length:film?(total||frames.length||5):Math.max(frames.length,count)},(_,i)=>film?filmFrames.get(i+1)||null:frames[i]||null);
 const label=blocked?BLOCKED_LABEL:queued?'排队中':failed?'没做成 · '+stage:j.status==='awaiting_confirmation'?'等组长看台词':stage==='合成'?'合成中':stage;
 return <article className={'mk clone-working-card'+(queued?' is-queued':'')+(failed?' is-failed':'')+(blocked?' is-blocked':'')} data-clone-job={j.id} data-stage={queued?'排队中':stage}>
  <div className="mc">
   {queued?<><StableImage className="full queue-cover" src={cover} alt="原片封面"/><div className="qmid">{j.queueAhead>0?'前面 '+j.queueAhead+' 条':'马上开始'}</div></>:<>
    {(progress.index===0||progress.index===2||film)&&<div className={film?'mtl':'mg'+(!total?' is-unknown':'')} style={film?{'--clone-film-progress':progress.fraction(3),'--clone-film-count':slots.length,gridTemplateColumns:'repeat('+slots.length+',minmax(0,1fr))'} as CSSProperties:undefined} aria-label={film?'合成 '+total+' 个镜头，进度 '+Math.round(progress.fraction(3)*100)+'%':total?'共 '+total+' 镜，已出 '+done+' 镜':'正在识别镜头'}>
     {slots.map((frame:any,i)=><i key={frame?mediaObjectPath(frame.src):'empty-'+i} style={film?{'--clone-film-index':i} as CSSProperties:undefined} className={frame?'has-frame'+(progress.index===2?' lit':''):''} title={frame?'第 '+frame.index+' 镜':'等待阶段小图'}>
      {frame&&<StableImage src={frame.src} alt={(film?'合成':progress.index===0?'原片':'已出')+'第 '+frame.index+' 镜小图'}/>}<em>{frame?.index||''}</em>
     </i>)}
    </div>}
    {progress.index===1&&<div className="mline">{card.line?.text?<div key={JSON.stringify(card.line)}>{j.mode==='remake'?<strong className="clone-remake-line">{lineChanges(card.line.changed?card.line.original:card.line.text,card.line.text).map((run,i)=>run.changed?<span className="clone-word-swap" key={i}>{run.original&&<s>{run.original}</s>}<span className="clone-word-new">{run.text}</span></span>:<span key={i}>{run.text}</span>)}</strong>:<>{card.line.changed&&card.line.original&&<s>{card.line.original}</s>}<strong>{card.line.text}</strong></>}</div>:<span className="clone-line-placeholder">台词写好后会出现在这里</span>}</div>}
    {progress.index===4&&<StableImage className="full" src={p.coverUrl||cover} alt="成片封面"/>}
    <div className="clone-card-status" role="status">{blocked?blockedNote(j,c.user):failed?j.failureReason||'停在这一步':progress.index===0?(total?'已拆出 '+total+' 个镜头':'正在识别原片镜头'):progress.index===2?(total?'已出 '+done+' / '+total+' 镜':'等待镜头数'):progress.index===3?(total?total+' 个镜头 · 正在合成':'正在合成'):''}</div>
   </>}
   <span className="clone-card-tag">{label}</span>
   <div className="clone-card-progress" aria-label="做片进度">{stages.map((s,i)=><span key={s} className={i===progress.index&&!queued?'is-current':i<progress.index?'is-done':''} aria-label={s+'：'+(queued||i>progress.index?'未开始':i<progress.index?'已完成':failed||blocked?'已停止':'正在做')}><i style={{'--p':progress.fraction(i)} as CSSProperties}/><small>{s}</small></span>)}</div>
   <div className="clone-card-actions"><button type="button" onClick={()=>void c.run(()=>c.originalSource(j))}>看原片</button><button type="button" onClick={()=>void c.run(()=>c.openDesk(j.id))}>看过程</button>{failed&&<button type="button" onClick={()=>void c.action(j,'retry')}>再做一次</button>}{cloneCancellable(j,c.user)&&<button type="button" onClick={()=>void c.action(j,'cancel')}>取消</button>}</div>
  </div>
  <div className="t1" title={j.sourceTitle||'复刻原片'}>{j.sourceTitle||'复刻原片'}</div><div className="t2" title={(j.product||'流量')+' · '+(j.accountName||j.talent||'')}>{j.product||'流量'} · {j.accountName||j.talent}</div>
 </article>;
}
