import {useState,type ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import type {VideoData} from '../../../server/modules/video/video-data';
import {CompanyTalentBoard} from '../accounts/CompanyTalentBoard';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import dataStyles from '../../generated/Data.css?inline';
import {webStyleNonce} from '../../utils/web-style-nonce';
import '../../styles/company/company-data-pages.css';

export function DataLayout({theme,children}:{theme:string;children:ReactNode}){
  // The original DataView supplies these scoped styles when the same cards are embedded.
  return <main className={'company-nav-width hb data-page company-data-page'+(theme==='dark'?' theme-dark':'')}>
    <style nonce={webStyleNonce}>{dataStyles}</style>
    {children}
  </main>;
}

type BoardProps={
  user:CurrentUser;theme:string;data?:VideoData;refreshKey:number;error:string;onRetry:()=>void;
  onNumbers:(film:VideoData['films'][number])=>void;
};
export function CompanyTalentsPage({user,theme,data,refreshKey,error,onRetry,onNumbers}:BoardProps){
  const [count,setCount]=useState<number>();
  return <DataLayout theme={theme}>
    <CompanyPageHead title="达人榜" section="数据" description="按所选周期的播放量排" metric={<><b>{count??'—'}</b> 个达人</>}/>
    {error&&<p role="alert">{error} <button type="button" onClick={onRetry}>再试一次</button></p>}
    {data?<CompanyTalentBoard user={user} theme={theme} data={data} refreshKey={refreshKey}
      onCount={setCount} onNumbers={onNumbers}/>:!error&&<p role="status">正在拿达人榜</p>}
  </DataLayout>;
}
