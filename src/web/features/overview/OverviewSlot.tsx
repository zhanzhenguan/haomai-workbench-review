import {lazy,Suspense} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import '../../styles/data/overview-slot.css';

const Overview=lazy(()=>import('./Overview'));

function BoardFrame(){
  return <section className="ov-board-frame" aria-busy="true">
    <h1>好麦 · 总览大屏</h1>
    <span role="status">正在读大屏数据…</span>
  </section>;
}

export function OverviewSlot({user}:{user:CurrentUser}){
  return <main className="ov-slot">
    <Suspense fallback={<BoardFrame/>}>
      <Overview isAdmin={user.role==='admin'} groupName={user.groupName??''} loadingFrame={<BoardFrame/>}/>
    </Suspense>
  </main>;
}
