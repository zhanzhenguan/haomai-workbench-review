import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type KeyboardEvent as ReactKeyboardEvent,type MouseEvent,type PointerEvent as ReactPointerEvent} from 'react';
import {createPortal} from 'react-dom';
import {useLibraryEntries} from '../features/library/CompanyLibrary';
import {PageNumericText} from '../features/motion/PageMotion';
import type {NavItem} from '../utils/navigation';
import {useBuildNavigation} from '../utils/build-refresh';
import '../styles/shell/top-nav.css';

// 11-29 用户定的方案丙：
// - 产品库 / 角色库 / 开头库 收成一个“素材库”下拉；
// - 窗口放不下时，从后往前按顺序收进“更多”，当前所在的页不收（同 Primer UnderlineNav、Ant Design 横向菜单）；
// - more:true 的入口（管理员的后台设置类）固定在“更多”里。
type Entry=Omit<NavItem,'more'>;
const LIBRARY='__library',MORE='__more';
const isOn=(cls?:string)=>!!cls&&cls.split(/\s+/).includes('on');
const Chevron=()=><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.6 5 6.6 8 3.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const Text=({n}:{n:Entry})=><>{n.label}{n.hasCount?<span className="nav-count"><PageNumericText value={n.count}/></span>:null}</>;

export function TopNav({items,className='nav',label='主导航',libraries=true,beforeNavigate}:{
  items:NavItem[];className?:string;label?:string;libraries?:boolean;beforeNavigate?:()=>Promise<unknown>;
}){
  const libraryEntries=useLibraryEntries();
  const {press,open}=useBuildNavigation(beforeNavigate);
  const navigate=(entry:Entry,event:MouseEvent<HTMLButtonElement>)=>open(event,isOn(entry.cls)?undefined:entry.path,entry.go);
  const nav=useRef<HTMLElement>(null),measure=useRef<HTMLDivElement>(null);
  const fixed=items.filter(n=>n.more),main=items.filter(n=>!n.more);
  const slots:Entry[]=libraries&&libraryEntries.length?[...main,{id:LIBRARY,label:'素材库',go:()=>{}}]:main;
  const activeId=main.find(n=>isOn(n.cls))?.id;
  const signature=slots.map(s=>s.id+'\u0001'+s.label+'\u0001'+(s.hasCount?s.count:'')).join('\u0002')+'|'+fixed.length;
  // null = every slot fits; otherwise the ids that stay on the bar.
  const [shown,setShown]=useState<string[]|null>(null);
  useLayoutEffect(()=>{
    const bar=nav.current,ruler=measure.current;if(!bar||!ruler)return;
    const ids=slots.map(s=>s.id),hasFixed=fixed.length>0;
    const fit=()=>{
      const kids=[...ruler.children] as HTMLElement[];
      const widths=ids.map((_,i)=>kids[i]?.offsetWidth||0),moreWidth=kids[ids.length]?.offsetWidth||0;
      const gap=parseFloat(getComputedStyle(bar).columnGap)||0,room=bar.clientWidth;
      const active=ids.indexOf(activeId||'');
      const need=(pick:number[],more:boolean)=>pick.reduce((sum,i)=>sum+widths[i],0)+(more?moreWidth:0)+gap*Math.max(0,pick.length+(more?1:0)-1);
      let pick:number[]=active>=0?[active]:[];
      for(let k=ids.length;k>0;k--){
        let candidate=[...Array(k).keys()];
        if(active>=k)candidate=[...candidate.slice(0,k-1),active];
        if(need(candidate,candidate.length<ids.length||hasFixed)<=room+.5){pick=candidate;break;}
      }
      const next=pick.length===ids.length?null:pick.map(i=>ids[i]);
      setShown(prev=>JSON.stringify(prev)===JSON.stringify(next)?prev:next);
    };
    fit();
    const sizes=new ResizeObserver(fit);sizes.observe(bar);sizes.observe(ruler);
    // Web fonts change the label widths once they arrive.
    void document.fonts?.ready.then(fit).catch(()=>{});
    return()=>sizes.disconnect();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[signature,activeId]);
  const keep=shown&&new Set(shown);
  const visible=keep?slots.filter(s=>keep.has(s.id)):slots;
  const folded=keep?slots.filter(s=>!keep.has(s.id)):[];
  const foldedItems=folded.filter(s=>s.id!==LIBRARY),foldedLibrary=folded.some(s=>s.id===LIBRARY);
  const groups=[foldedItems,foldedLibrary?libraryEntries:[],fixed].filter(g=>g.length) as Entry[][];
  const moreOn=groups.some(g=>g.some(n=>isOn(n.cls)));
  return <nav ref={nav} className={className+' top-nav'} aria-label={label}>
    {visible.map(s=>s.id===LIBRARY
      ?<NavMenu key={LIBRARY} label="素材库" groups={[libraryEntries]} press={press} navigate={navigate}/>
      :<button key={s.id} type="button" data-perf={s.perf} className={s.cls} aria-current={isOn(s.cls)?'page':undefined}
        onPointerDown={press} onClick={event=>navigate(s,event)}><Text n={s}/></button>)}
    {groups.length>0&&<NavMenu key={MORE} label="更多" groups={groups} cls={moreOn?'on':''} press={press} navigate={navigate}/>}
    <div ref={measure} className="top-nav-ruler" aria-hidden="true">
      {slots.map(s=>s.id===LIBRARY
        ?<button key={LIBRARY} type="button" tabIndex={-1} className="top-nav-drop">素材库<Chevron/></button>
        :<button key={s.id} type="button" tabIndex={-1} className={s.cls}><Text n={s}/></button>)}
      <button type="button" tabIndex={-1} className="top-nav-drop">更多<Chevron/></button>
    </div>
  </nav>;
}

function NavMenu({label,groups,cls='',press,navigate}:{
  label:string;groups:Entry[][];cls?:string;press:(event:ReactPointerEvent<HTMLButtonElement>)=>void;
  navigate:(entry:Entry,event:MouseEvent<HTMLButtonElement>)=>void;
}){
  const [open,setOpen]=useState(false);
  const [place,setPlace]=useState<{top:number;left:number;vars:Record<string,string>;dark:boolean}|null>(null);
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
  const focusItem=(index:number)=>{const items=[...(panel.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')||[])];if(!items.length)return;items[(index+items.length)%items.length].focus();};
  const show=(focusFirst=false)=>{
    const button=trigger.current;if(!button)return;
    const r=button.getBoundingClientRect(),root=button.closest<HTMLElement>('.hb')||document.body,style=getComputedStyle(root);
    const token=(name:string)=>style.getPropertyValue(name).trim();
    // The menu goes to <body> so no page transform or overflow clips it; it carries the page's own colours along.
    const vars:Record<string,string>={};
    for(const [name,from] of [['--tn-bg','--sheet'],['--tn-ink','--ink'],['--tn-hair','--hair']] as const){const value=token(from);if(value)vars[name]=value;}
    vars['--tn-font']=getComputedStyle(button).fontFamily;
    setPlace({top:Math.round(r.bottom+10),left:Math.round(r.left-12),vars,dark:!!button.closest('.theme-dark,[data-theme="dark"]')});
    setOpen(true);
    if(focusFirst)requestAnimationFrame(()=>focusItem(0));
  };
  const close=(refocus=false)=>{setOpen(false);if(refocus)trigger.current?.focus();};
  useLayoutEffect(()=>{
    // Keep the menu inside the window on the right edge.
    const el=panel.current;if(!open||!el||!place)return;
    const width=el.getBoundingClientRect().width,left=Math.max(8,Math.min(place.left,innerWidth-width-8));
    if(left!==place.left)setPlace({...place,left});
  },[open,place]);
  useEffect(()=>{
    if(!open)return;
    const outside=(e:PointerEvent)=>{const t=e.target as Node;if(panel.current?.contains(t)||trigger.current?.contains(t))return;close();};
    const away=()=>close();
    document.addEventListener('pointerdown',outside,true);
    window.addEventListener('resize',away);window.addEventListener('scroll',away,true);window.addEventListener('blur',away);
    return()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',away);window.removeEventListener('scroll',away,true);window.removeEventListener('blur',away);};
  },[open]);
  const onTriggerKey=(e:ReactKeyboardEvent)=>{if(e.key==='ArrowDown'){e.preventDefault();show(true);}};
  const onMenuKey=(e:ReactKeyboardEvent)=>{
    const items=[...(panel.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')||[])],at=items.indexOf(document.activeElement as HTMLButtonElement);
    if(e.key==='Escape'){e.preventDefault();close(true);}
    else if(e.key==='ArrowDown'){e.preventDefault();focusItem(at+1);}
    else if(e.key==='ArrowUp'){e.preventDefault();focusItem(at<0?-1:at-1);}
    else if(e.key==='Home'){e.preventDefault();focusItem(0);}
    else if(e.key==='End'){e.preventDefault();focusItem(-1);}
    else if(e.key==='Tab')close();
  };
  return <>
    <button ref={trigger} type="button" className={('top-nav-drop '+cls).trim()} aria-haspopup="menu" aria-expanded={open}
      onClick={()=>open?close():show()} onKeyDown={onTriggerKey}>{label}<Chevron/></button>
    {open&&place&&createPortal(<div ref={panel} className="top-nav-pop" role="menu" aria-label={label} data-dark={place.dark||undefined}
      style={{...place.vars,top:place.top,left:place.left} as CSSProperties} onKeyDown={onMenuKey}>
      {groups.map((group,g)=><div key={g} role="group">
        {g>0&&<div role="separator"/>}
        {group.map(n=><button key={n.id} type="button" role="menuitem" data-perf={n.perf} className={isOn(n.cls)?'on':undefined}
          aria-current={isOn(n.cls)?'page':undefined} onPointerDown={press}
          onClick={event=>{close();navigate(n,event);}}><Text n={n}/></button>)}
      </div>)}
    </div>,document.body)}
  </>;
}
