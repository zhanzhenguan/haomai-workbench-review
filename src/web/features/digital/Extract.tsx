import {useEffect,useReducer,useRef,useState} from "react";
import {AvatarEditor} from "../../components/Avatar";
import {Sheet} from "../../components/ui";
import {logoutRequest} from "../../utils/api";
import {BenchmarkLayer} from '../data/BenchmarkUI';
import {ExtractController} from "./ExtractController";
import {ExtractView} from "../../generated/ExtractView";
import type {MemberRoute} from "../../utils/navigation";
export function ExtractPage({user,theme,onLogout,navigate}:{user:any;theme:string;onLogout:()=>void;navigate:(r:MemberRoute)=>void}){
  const [me,setMe]=useState(false);
  const [,render]=useReducer(n=>n+1,0),controller=useRef<ExtractController>();controller.current ||=new ExtractController(user,theme,onLogout,navigate);const c=controller.current;c.props.theme=theme;c.onChange=render;
  useEffect(()=>{void c.start();return()=>c.stop();},[c]);return <><ExtractView v={{...c.renderVals(),avatarUser:user,openMe:()=>setMe(true)}}/><div className={c.renderVals().themeClass} style={{minHeight:0,paddingBottom:0}}><BenchmarkLayer ui={c.bench}/>{me&&<Sheet title="我的账号" sub={user.name+" · "+user.groupName+" · "+(user.teamLead?"小组长":"组员")} onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void c.act(async()=>{await logoutRequest();onLogout();})}>退出登录</button>}><AvatarEditor user={user} say={message=>c.say(message)}/><p className="note">{user.phone}</p></Sheet>}</div></>;
}
