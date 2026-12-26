import {PageCheck,PageWait,PageProgress} from '../motion/PageMotion';
import '../../styles/admin/submit-feedback.css';

type Progress={stage:string;videoIndex:number;completedVideos:number;totalVideos:number;completedBytes:number;totalBytes:number};
export function SubmitFeedback({feedback,warning,dismiss,retry}:{feedback?:{phase:string;text:string;progress?:Progress};warning?:string;dismiss?:()=>void;retry?:()=>void}) {
  if(!feedback&&!warning)return null;
  const pending=feedback?.phase==='copying'||feedback?.phase==='registering';
  const p=pending?feedback?.progress:undefined,mb=(n:number)=>(n/1024**2).toFixed(1);
  const detail=p?(p.stage==='checking'?`正在检查第 ${p.videoIndex} / ${p.totalVideos} 条原片，检查完就开始拷贝`:p.stage==='documents'?`${p.completedVideos} / ${p.totalVideos} 条视频已拷好，正在整理文案`:p.stage==='done'?`${p.completedVideos} / ${p.totalVideos} 条视频已拷好，正在确认这批`:`正在${p.stage==='verifying'?'校验':'拷'}第 ${p.videoIndex} / ${p.totalVideos} 条`)+ (p.stage==='checking'?'':` · 已拷 ${mb(p.completedBytes)} / ${mb(p.totalBytes)} MB`):'';
  return <section className={'submit-feedback '+(feedback?.phase||'')} aria-label="交剪辑结果">
    {feedback?<div role="status" aria-live="polite" aria-atomic="true">
      {pending?<PageWait text={feedback.text}/>:<><strong>{feedback.phase==='success'?<><PageCheck/>已交上</>:'这次没交完'}</strong><p>{feedback.text}</p></>}
      {p?<div className="submit-transfer"><p>{detail}</p>{p.stage!=='checking'?<PageProgress value={p.totalBytes?Math.min(100,p.completedBytes/p.totalBytes*100):0}/>:null}</div>:null}
    </div>:null}
    {warning?<div className="submit-binding-warning" role="status"><p>{warning}</p><button className="bs sm" type="button" onClick={retry}>重试对号</button></div>:null}
    {feedback&&!pending?<button className="link sm submit-dismiss" type="button" onClick={dismiss} aria-label="收起交剪辑提示">收起</button>:null}
  </section>;
}
