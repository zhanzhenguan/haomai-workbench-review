import {useClone,cloneHotValues} from '../clone/CloneEntry';
import {useEffect,useReducer,useRef,useState} from "react";
import {AvatarEditor} from "../../components/Avatar";
import {Sheet} from "../../components/ui";
import {logoutRequest} from "../../utils/api";
import {BenchmarkLayer} from '../data/BenchmarkUI';
import {HotController} from "./HotController";
import {HotView} from "../../generated/HotView";
import type {MemberRoute} from "../../utils/navigation";
export function HotPage({user,theme,onLogout,navigate,onSubmit}:{user:any;theme:string;onLogout:()=>void;navigate:(route:MemberRoute)=>void;onSubmit:(doc:any)=>void}){
  useClone();
  const [me,setMe]=useState(false);
  const [,render]=useReducer(n=>n+1,0),controller=useRef<HotController>();controller.current ||=new HotController(user,theme,onLogout,navigate,onSubmit);const c=controller.current;c.props.theme=theme;c.onChange=render;
  const source=useRef<HTMLInputElement>(null),shots=useRef<HTMLInputElement>(null);c.chooseFiles=kind=>{if(kind==="shots")shots.current?.click();else if(source.current){source.current.accept=c.state.chats[c.state.chatId]?.srcKind==="video"?"video/*":"image/jpeg,image/png";source.current.click();}};
  useEffect(()=>{void c.start();return()=>c.stop();},[c]);
  return <div onPaste={e=>{if(e.defaultPrevented||!e.clipboardData.files.length)return;e.preventDefault();const files=[...e.clipboardData.files],id=c.state.chatId,chat=c.state.chats[id];if(!chat)return;if(chat.outside&&!chat.srcDone){c.chatPatch(id,{srcKind:"shots"});void c.act(()=>c.readSource(id,"shots",files));}else void c.act(()=>c.upload(files));}}><HotView v={{...cloneHotValues(c,c.renderVals()),avatarUser:user,openMe:()=>setMe(true)}}/><div className={c.renderVals().themeClass} style={{minHeight:0,paddingBottom:0}}><BenchmarkLayer ui={c.bench}/>{me&&<Sheet title="我的账号" sub={user.name+" · "+user.groupName+" · "+(user.teamLead?"小组长":"组员")} onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void c.act(async()=>{await logoutRequest();onLogout();})}>退出登录</button>}><AvatarEditor user={user} say={message=>c.say(message)}/><p className="note">{user.phone}</p></Sheet>}</div><input ref={source} hidden type="file" multiple aria-label="爆款视频或截图" onChange={e=>{const files=[...(e.target.files||[])];e.target.value="";void c.act(()=>c.readSource(c.state.chatId,c.state.chats[c.state.chatId]?.srcKind,files));}}/><input ref={shots} hidden type="file" multiple accept="image/jpeg,image/png" aria-label="上传产品截图" onChange={e=>{const files=[...(e.target.files||[])];e.target.value="";void c.act(()=>c.upload(files));}}/></div>;
}
