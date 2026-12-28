import {CloneJobs,CloneAdmin,CloneTodoNotice} from '../clone/CloneEntry';
import {useEffect, useRef, useState} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {TeamView} from '../../generated/TeamView';
import {useDashboard} from '../../hooks/dashboard';
import {memberNav, type MemberRoute} from '../../utils/navigation';
import {AvatarEditor} from '../../components/Avatar';
import {Sheet} from '../../components/ui';
import {logoutRequest} from '../../utils/api';

export function TeamPage({tab='team',user,theme,onLogout,navigate,digitalEnabled}:{tab?:'team'|'clone';user:CurrentUser;theme:string;onLogout:()=>void;navigate:(route:MemberRoute)=>void;digitalEnabled:boolean}) {
  const [me,setMe]=useState(false),[toast,setToast]=useState('');
  const timer=useRef<ReturnType<typeof setTimeout>>();
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  const say=(text:string)=>{setToast(text);clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),2600);};
  const dashboard=useDashboard({user,theme,onLogout,say,team:true});
  // 复刻出片 is its own tab (/workspace/clone); 我的小组 only gets a one-line reminder when jobs need a look.
  const onClone=tab==='clone';
  return <><TeamView v={{...dashboard.v,cloneNotice:onClone?null:<CloneTodoNotice open={()=>navigate('clone')}/>,cloneTodos:onClone?<CloneJobs todo/>:null,cloneAdmin:onClone?<CloneAdmin/>:null,teamShowOverview:!onClone,...(onClone?{pmPageTab:'clone'}:{}),avatarUser:user,memberNav:memberNav(tab,navigate,digitalEnabled,!!user.teamLead),openMe:()=>setMe(true),hasToast:!!toast,toast}}/>
    <div className={dashboard.v.themeClass} style={{minHeight:0,paddingBottom:0}}>{dashboard.layer}{me&&<Sheet title="我的账号" sub={user.name+' · '+user.groupName+' · 小组长'} onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void logoutRequest().then(onLogout).catch(e=>say(e.message))}>退出登录</button>}><AvatarEditor user={user} say={say}/><p className="note">{user.phone}</p></Sheet>}</div></>;
}
