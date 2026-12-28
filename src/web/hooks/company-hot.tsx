import {useLayoutEffect,type MouseEvent} from 'react';
import type {CurrentUser} from '../../shared/schema';
import {useBenchmarks} from '../features/data/BenchmarkUI';
import {CloneAdmin,CloneJobs,CloneTodoNotice,useClone} from '../features/clone/CloneEntry';
import {companyPaths as p} from '../utils/company-navigation';
import {goPage} from './video-read';
import {useBuildNavigation} from '../utils/build-refresh';

export function useCompanyHot(role:'Admin'|'Leader',user:CurrentUser,path:string,say:(message:string)=>void){
  const overview=path===p.overview;
  const showingHot=path===p.hot||path===p.benchmarks||path===p.clone||path===p.cloneProducer;
  const bench=useBenchmarks(role,user,say,overview||showingHot);
  const clone=useClone(),progress=path===p.clone;
  const library=path===p.benchmarks,original=path===p.hot;
  const openProgress=()=>goPage(p.clone);
  const {press,open}=useBuildNavigation();
  const openTab=(target:string)=>(event:MouseEvent<HTMLButtonElement>)=>{
    if(new URL(target,location.href).href!==location.href)open(event,target,()=>goPage(target));
  };
  useLayoutEffect(()=>{
    bench.state.page=showingHot?'hot':'overview';
    bench.state.tab=library?'lib':original?'hot':'';
    bench.onPage=()=>{if(location.pathname!==p.benchmarks)goPage(p.benchmarks);};
  },[bench,showingHot,library,original]);
  return {bench,showingHot,values:{
    ...bench.values(),
    cloneNotice:overview?<CloneTodoNotice open={openProgress}/>:null,
    cloneTodos:progress?(clone.enabled?<CloneJobs todo/>:<p className="empty">复刻出片暂未开放</p>):null,
    cloneAdmin:progress&&role==='Admin'?<CloneAdmin/>:null,
    benchmarkLibraryTab:library,
    benchmarkOriginalHotTab:original,
    benchmarkLibraryClass:library?'on':'',
    benchmarkOriginalClass:original?'on':'',
    cloneProgressClass:progress?'on':'',
    pressCompanyHotTab:press,
    showBenchmarkLibrary:openTab(p.benchmarks),
    showOriginalHot:openTab(p.hot),
    showCloneProgress:openTab(p.clone),
  }};
}
