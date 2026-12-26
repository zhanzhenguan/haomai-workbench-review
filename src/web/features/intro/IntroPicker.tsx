import {useRef,useState} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type {Intro,IntroTalent} from '../../../shared/intro';
import {introDuration} from '../../utils/intro-api';
import {IntroThumb} from '../qihao/IntroLibrary';
import {IntroTalentAvatar} from './IntroTalentAvatar';
import '../../styles/workspace/intro-library.css';

type PickerProps={product:string;choices:Intro[];groups:{id:string;name:string}[];groupId:string;talent:IntroTalent|null;mixed:boolean;fixed:boolean;fixedUnknown?:boolean;count:number;ready:boolean;selected?:string|null;theme:string;anchor?:DOMRect;readError?:string;onRetry?:()=>void;onPick:(intro:Intro|null)=>Promise<void>;onClose:()=>void};
export function IntroPicker({product,choices,groups,groupId,talent,mixed,fixed,fixedUnknown,count,ready,selected,theme,anchor,readError,onRetry,onPick,onClose}:PickerProps){
  const [group,setGroup]=useState(groupId),[busy,setBusy]=useState(false),[error,setError]=useState('');const ref=useRef<HTMLDivElement>(null);
  const previousFocus=useRef<HTMLElement|null>(null);
  const entries=choices.filter(i=>!group||i.groupId===group);
  const general=entries.filter(i=>i.kind!=='talent'),dedicated=entries.filter(i=>i.kind==='talent'&&i.talentId===talent?.id);
  const same=(i:Intro)=>!!product&&!i.legacyProduct&&i.product===product;
  const sections:{id:string;subtitle?:string;items:Intro[];talent?:IntroTalent|null}[]=mixed?[{id:'mixed',items:general}]:[
    {id:'talent-same',subtitle:product,items:dedicated.filter(same),talent},
    {id:'talent-other',subtitle:product?'别的':'不限产品',items:dedicated.filter(i=>!same(i)),talent},
    {id:'general-same',subtitle:product,items:general.filter(same)},
    {id:'general-any',subtitle:'不限产品',items:general.filter(i=>!i.product)},
    {id:'general-other',subtitle:'别的产品',items:general.filter(i=>i.product&&!same(i))},
  ];
  const pick=async(i:Intro|null)=>{if(busy)return;setBusy(true);setError('');try{await onPick(i);onClose();}catch(e){setError((e as Error).message);setBusy(false);}};
  const left=Math.max(12,Math.min(anchor?.left??window.innerWidth/2-220,window.innerWidth-452));
  const height=Math.min(585,window.innerHeight-24),below=(anchor?.bottom??92)+8,above=(anchor?.top??0)-height-8;
  const top=below+height<=window.innerHeight-12?below:above>=12?above:window.innerHeight-height-12;
  // Keep the picker inside its scroll lock, with the sticky header in the same scroll area as the choices.
  return <Dialog.Root open onOpenChange={open=>{if(!open)onClose();}}><Dialog.Portal>
    <Dialog.Overlay asChild><div className="intro-scope intro-overlay" data-theme={theme}>
    <Dialog.Content asChild aria-describedby={undefined} onOpenAutoFocus={event=>{
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      event.preventDefault();
      ref.current?.focus();
    }} onCloseAutoFocus={event=>{
      event.preventDefault();
      previousFocus.current?.focus({preventScroll:true});
    }}>
    <div className="picker" aria-modal="true" tabIndex={-1} ref={ref} style={{left,top,maxHeight:height}}>
      <Dialog.Title className="sr-only">选开头</Dialog.Title>
      <div className="ph"><b>{count>1?'给 '+count+' 条选同一个开头':'给这条选开头'}</b>{groups.length>0&&<span className="seg" role="group" aria-label="开头所在组">{groups.map(g=><button key={g.id} aria-pressed={group===g.id} className={group===g.id?'on':''} onClick={()=>setGroup(g.id)}>{g.name}</button>)}</span>}</div>
      <div className="picker-list">
        {mixed?<div className="intro-picker-note">选的片子不是同一个达人，只列通用的</div>:talent&&<div className="intro-picker-film"><IntroTalentAvatar name={talent.name} url={talent.avatarUrl}/>{talent.name}的片子</div>}
        {fixed&&<div className="intro-picker-note"><strong>这条已带固定开头</strong> · <span>默认不再加</span></div>}
        {fixedUnknown&&<div className="intro-picker-note">固定开头待确认</div>}
        <button className={'none '+(count===1&&!selected?'cur':'')} aria-pressed={count===1&&!selected} disabled={busy||!ready} onClick={()=>void pick(null)}>不加开头</button>
        {sections.filter(section=>section.items.length>0).map(({id,subtitle,items,talent:owner})=><section key={id}>
          <div className="sec">{owner&&<IntroTalentAvatar name={owner.name} url={owner.avatarUrl}/>}<span><b>{owner?owner.name+'专属':'通用'}</b>{subtitle&&' · '+subtitle}</span></div>
          <div className="pg">{items.map(i=><button key={i.id} className={'po '+(i.id===selected?'cur':'')} aria-pressed={i.id===selected} disabled={busy} onClick={()=>void pick(i)}>
            <span className="th"><IntroThumb intro={i}/><span className="len">{introDuration(i.durationMs)}</span>{i.heavy&&<span className="heavy">用得多</span>}</span>
            <b className="nm2">{i.name}</b>{i.legacyProduct&&<small>{i.product} · 旧</small>}<small>这个号 {i.accountUses} 次</small><small>今天全公司 {i.todayUses} 次</small>
          </button>)}</div>
        </section>)}
        {(error||readError)&&<p role="alert">{error||readError}{readError&&onRetry&&<> <button onClick={onRetry}>再试一次</button></>}</p>}
      </div>
    </div></Dialog.Content></div></Dialog.Overlay></Dialog.Portal></Dialog.Root>;
}
export function IntroAttachment({selected:i,fixed,filmDuration,pick,remove,mode='cover',disabled=false}:{selected?:Intro|null;fixed?:boolean;filmDuration?:string;pick:(event:React.MouseEvent)=>void;remove?:()=>void;mode?:'cover'|'row'|'detail';disabled?:boolean}){
  const className='intro-scope intro-inline '+(mode==='cover'?'intro-cover-attachment':mode==='row'?'intro-row-attachment':'intro-detail-attachment');
  if(!i)return <span className={className}>
    <button className={fixed?'intro-fixed':mode==='cover'?'addop':mode==='detail'?'bs sm':'add'} disabled={disabled} onClick={e=>{e.stopPropagation();pick(e);}}>
      {fixed?<><i aria-hidden="true"/>已带固定开头{mode==='detail'?' · 出片时就拼好了':''}</>:'＋ '+(mode==='cover'?'开头':'加开头')}
    </button>
    {mode==='cover'&&<span className="dur">{filmDuration}</span>}
  </span>;
  const talent=i.kind==='talent'?i.talentName:null;
  return <span className={className}>
    <span className={mode==='cover'?'ob attached':mode==='row'?'oc':'orow'}>
      <button className="om" disabled={disabled} onClick={e=>{e.stopPropagation();pick(e);}} aria-label="换开头">
        <IntroThumb intro={i}/>{mode==='cover'&&talent&&<IntroTalentAvatar name={talent} url={i.talentAvatarUrl}/>}
      </button>
      <span className={'ot t'+(mode==='cover'?' two':'')} onClick={disabled?undefined:pick}>
        <b>{i.name}</b>
        {mode!=='cover'&&<small className="intro-usage">{talent&&<><IntroTalentAvatar name={talent} url={i.talentAvatarUrl}/>{talent}专属 · </>}这个号 {i.accountUses} 次{mode==='detail'&&<> · 今天全公司 {i.todayUses} 次</>}</small>}
        {mode==='row'&&<small>今天全公司 {i.todayUses} 次</small>}
      </span>
      {mode!=='cover'&&<button className="lk" disabled={disabled} onClick={e=>{e.stopPropagation();if(mode==='row'&&remove)remove();else pick(e);}}>{mode==='row'&&remove?'去掉':'换'}</button>}
      {mode==='cover'&&<span className="dur">{introDuration(i.durationMs)}+{filmDuration}</span>}
    </span>
  </span>;
}
