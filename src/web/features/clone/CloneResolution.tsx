import type {ProducerResolution} from '../../../shared/editing/producer';
import {AnimatePresence,motion,useReducedMotion} from 'framer-motion';
import '../../styles/motion/resolution-look.css';

export function CloneResolution({value,onChange,disabled=false}:{value:ProducerResolution;onChange:(value:ProducerResolution)=>void;disabled?:boolean}){
 return <div className="clone-resolution" role="radiogroup" aria-label="清晰度"><span>清晰度</span><div className={'resolution-switch'+(value==='480P'?' lo':'')}><i aria-hidden="true"/>{(['720P','480P'] as const).map(resolution=><button type="button" role="radio" aria-checked={value===resolution} className={value===resolution?'on':''} key={resolution} disabled={disabled} onClick={()=>onChange(resolution)}><b>{resolution}</b> {resolution==='480P'?'省积分':'更清楚'}</button>)}</div><small className="resolution-note">{value==='480P'?'画面糊一点，分数少约 1/4':'默认，画面最清楚'}</small></div>;
}

export function RollingEstimate({value}:{value:string}){
 const reduced=useReducedMotion();
 return <span className="resolution-rolling"><AnimatePresence initial={false} mode="wait"><motion.span key={value} initial={reduced?false:{y:'60%',opacity:0}} animate={{y:0,opacity:1}} exit={reduced?{opacity:1}:{y:'-60%',opacity:0}} transition={{duration:reduced?0:.15,ease:[.2,.9,.3,1]}}>{value}</motion.span></AnimatePresence></span>;
}
