import {useEffect,useLayoutEffect,useRef,useState} from 'react';

/** Wait for async host data, then reveal and locate this one item only once per address. */
export function useDigitalItemFocus(controller:any) {
  const read=()=>new URLSearchParams(location.search).get('item')||'';
  const [query,setQuery]=useState(()=>({id:read()}));
  const request=useRef<{query:typeof query;prepared:boolean;focused:boolean;clear?:()=>void}>({query,prepared:false,focused:false});
  useEffect(()=>{
    const change=()=>setQuery({id:read()});
    window.addEventListener('popstate',change);
    return()=>{window.removeEventListener('popstate',change);request.current.clear?.();controller.focusItemId='';};
  },[controller]);
  useLayoutEffect(()=>{
    if(request.current.query!==query){
      request.current.clear?.();controller.focusItemId='';
      request.current={query,prepared:false,focused:false};
    }
    const current=request.current,{id}=query;
    if(!id)return;
    if(!current.prepared){
      if(!controller.dto?.items?.some((item:any)=>item.id===id))return;
      current.prepared=true;controller.focusItemId=id;controller.confirmOnly=false;
      controller.setState({tab:'all'});return;
    }
    if(current.focused)return;
    const row=[...document.querySelectorAll<HTMLElement>('.dm-row[data-dm-id]')].find(el=>el.dataset.dmId===id);
    if(!row)return;
    current.focused=true;row.scrollIntoView({block:'center',behavior:'instant'});
    row.dataset.stuckTarget='true';
    const timer=setTimeout(()=>delete row.dataset.stuckTarget,1200);
    current.clear=()=>{clearTimeout(timer);delete row.dataset.stuckTarget;};
  });
}
