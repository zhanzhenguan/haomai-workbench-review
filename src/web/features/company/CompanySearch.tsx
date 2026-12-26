import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useId,useLayoutEffect,useRef,useState,type ComponentType,type KeyboardEvent,type RefObject} from 'react';
import {roleLabels} from '../../../shared/core/role-labels';
import {api} from '../../utils/api';
import {editingFieldFocused,useBuildNavigation} from '../../utils/build-refresh';
import {companyPaths,type CompanyIcon,type CompanySection} from '../../utils/company-navigation';
import {goPage} from '../../utils/navigation';
import '../../styles/company/company-search.css';

type NamedItem={id:string;name:string};
type SearchData={
  people:(NamedItem&{groupName:string|null;role:'leader'|'member'|'teamLead'})[];
  accounts:(NamedItem&{ownerName:string;groupName:string|null})[];
  talents:NamedItem[];
  products:NamedItem[];
};
type Result={key:string;name:string;path:string;icon:CompanyIcon;note?:string};
type Group={label:string;items:Result[]};
type SearchProps={
  sections:CompanySection[];
  accountPath:(id:string)=>string;
  icon:ComponentType<{name:CompanyIcon|'search'|'x'}>;
};
const limit=8;

function resultGroups(data:SearchData|undefined,term:string,sections:CompanySection[],accountPath:SearchProps['accountPath']):Group[]{
  if(!term)return [];
  const query=term.toLowerCase();
  const groups:Group[]=[
    {label:'人',items:(data?.people??[]).slice(0,limit).map(person=>({
      key:'person:'+person.id,name:person.name,path:companyPaths.people,icon:'users',
      note:[person.groupName||'组别未知',person.role==='teamLead'?'小组长':roleLabels[person.role]].join(' · '),
    }))},
    {label:'视频号',items:(data?.accounts??[]).slice(0,limit).map(account=>({
      key:'account:'+account.id,name:account.name,path:accountPath(account.id),icon:'link',
      note:[account.ownerName,account.groupName||'组别未知'].join(' · '),
    }))},
    {label:'达人',items:(data?.talents??[]).slice(0,limit).map(talent=>({
      key:'talent:'+talent.id,name:talent.name,path:companyPaths.talents,icon:'user',
    }))},
    {label:'产品',items:(data?.products??[]).slice(0,limit).map(product=>({
      key:'product:'+product.id,name:product.name,path:companyPaths.products,icon:'box',
    }))},
    {label:'页面',items:sections.flatMap(section=>section.pages
      .filter(page=>page.label.toLowerCase().includes(query)||section.label.toLowerCase().includes(query))
      .map(page=>({key:page.path,name:page.label,path:page.path,icon:page.icon,note:section.label}))).slice(0,limit)},
  ];
  return groups.filter(group=>group.items.length);
}

function SearchDialog({sections,accountPath,icon:Icon,onClose}:SearchProps&{onClose:()=>void}){
  const input=useRef<HTMLInputElement>(null),panel=useRef<HTMLDivElement>(null);
  const listId=useId();
  const [text,setText]=useState(''),[composing,setComposing]=useState(false);
  const [reply,setReply]=useState<SearchData|'error'|null>(null),[attempt,setAttempt]=useState(0);
  const [selected,setSelected]=useState<string|null>(null);
  const {press,open}=useBuildNavigation(undefined,panel);
  const term=text.trim();
  function change(value:string){
    const next=[...value].slice(0,50).join('');
    if(next.trim()!==term){setReply(null);setSelected(null);}
    setText(next);
  }

  useLayoutEffect(()=>{
    if(!term||composing)return;
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      try{
        const data=await api<SearchData>('/search?'+new URLSearchParams({q:term}),{signal:controller.signal,timeoutMs:20_000});
        if(!controller.signal.aborted)setReply(data);
      }catch{
        if(!controller.signal.aborted)setReply('error');
      }
    },200);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[term,composing,attempt]);

  const groups=resultGroups(reply&&reply!=='error'?reply:undefined,term,sections,accountPath);
  const rows=groups.flatMap(group=>group.items);
  const active=rows.find(row=>row.key===selected)??rows[0];
  const optionId=(row:Result)=>listId+'-'+rows.indexOf(row);
  const marker=term?new RegExp('('+term.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')+')','iu'):undefined;
  function keyDown(event:KeyboardEvent<HTMLInputElement>){
    if(!active||composing||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return;
    if(event.key==='Enter'){
      event.preventDefault();
      document.getElementById(optionId(active))?.click();
    }else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      const step=event.key==='ArrowDown'?1:-1;
      const next=rows[(rows.indexOf(active)+step+rows.length)%rows.length];
      setSelected(next.key);
      document.getElementById(optionId(next))?.scrollIntoView({block:'nearest'});
    }
  }
  return <>
    <Dialog.Overlay className="company-search-shade"/>
    <Dialog.Content ref={panel} className="company-search-panel" aria-describedby={undefined}
      onOpenAutoFocus={event=>{event.preventDefault();input.current?.focus();}}>
      <Dialog.Title className="company-search-title">全局搜索</Dialog.Title>
      <div className="company-search-field">
        <Icon name="search"/>
        <input ref={input} role="combobox" aria-label="搜索关键词" aria-autocomplete="list" aria-controls={listId}
          aria-expanded={!!term} aria-activedescendant={active?optionId(active):undefined}
          autoComplete="off" spellCheck={false} placeholder="搜人、视频号、达人、产品或页面" value={text}
          onChange={event=>change(event.currentTarget.value)} onCompositionStart={()=>setComposing(true)}
          onCompositionEnd={()=>setComposing(false)} onKeyDown={keyDown}/>
        <span className="company-search-esc" aria-hidden="true">Esc</span>
        <Dialog.Close asChild><button type="button" className="company-search-close" aria-label="关闭搜索"><Icon name="x"/></button></Dialog.Close>
      </div>
      <div className="company-search-body" hidden={!term}>
        <div id={listId} role="listbox" aria-label="搜索结果">
          {groups.map(group=><div role="group" aria-label={group.label} key={group.label}>
            <h3>{group.label} <span>{group.items.length}</span></h3>
            {group.items.map(row=><a id={optionId(row)} key={row.key} href={row.path} role="option" tabIndex={-1}
              aria-selected={active===row} onMouseEnter={()=>setSelected(row.key)} onPointerDown={press}
              onClick={event=>{
                if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
                event.preventDefault();
                onClose();
                open(event,location.pathname+location.search+location.hash===row.path?undefined:row.path,()=>goPage(row.path));
              }}>
              <Icon name={row.icon}/>
              <b>{marker?row.name.split(marker).map((part,i)=>i%2?<mark key={i}>{part}</mark>:part):row.name}</b>
              {row.note&&<small>{row.note}</small>}
            </a>)}
          </div>)}
        </div>
        {reply===null&&!composing&&<p className="company-search-state" role="status">正在找…</p>}
        {reply==='error'&&<div className="company-search-state" role="status">
          <span>没搜到，稍后再试</span>
          <button type="button" onClick={()=>{setReply(null);setAttempt(value=>value+1);input.current?.focus();}}>重试</button>
        </div>}
        {reply&&reply!=='error'&&!rows.length&&<p className="company-search-state" role="status">没找到</p>}
      </div>
    </Dialog.Content>
  </>;
}

export function CompanySearch({container,...props}:SearchProps&{container:RefObject<HTMLDivElement>}){
  const [visible,setVisible]=useState(false);
  const Icon=props.icon;
  useEffect(()=>{
    const shortcut=(event:globalThis.KeyboardEvent)=>{
      if(event.defaultPrevented||event.isComposing||event.repeat||event.altKey||event.shiftKey||
        !(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='k'||editingFieldFocused())return;
      event.preventDefault();
      setVisible(true);
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[]);
  useEffect(()=>{
    if(!visible)return;
    const close=()=>setVisible(false);
    window.addEventListener('popstate',close);
    return ()=>window.removeEventListener('popstate',close);
  },[visible]);
  return <Dialog.Root open={visible} onOpenChange={setVisible}>
    <Dialog.Trigger asChild>
      <button type="button" className="company-icon-button company-search-trigger" aria-label="搜索"
        aria-keyshortcuts="Control+K Meta+K" title="搜索">
        <Icon name="search"/><span>搜索</span><kbd>Ctrl K</kbd>
      </button>
    </Dialog.Trigger>
    {visible&&<Dialog.Portal container={container.current}>
      <SearchDialog {...props} onClose={()=>setVisible(false)}/>
    </Dialog.Portal>}
  </Dialog.Root>;
}
