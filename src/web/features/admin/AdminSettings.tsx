import {editingNavigation,goEditing,goManage} from '../../utils/navigation';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {ExperienceSettings} from '../data/Experience';
import {CompanySystemSettings} from '../company/CompanySystemSettings';
import {useEffect,useReducer,useRef,useState} from "react";
import {AvatarEditor} from "../../components/Avatar";
import {AdminSettingsUiController} from "../../generated/AdminSettingsUiController";
import {AdminSettingsView} from "../../generated/AdminSettingsView";
import {api,invalidateSession,type HttpError} from "../../utils/api";
import {startClock,stopClock,clockValues,uiAction} from "../../utils/page-runtime";
import {beginButtonFeedback} from "../motion/motion-feedback";
import {checkLibraryRoot} from "../../../shared/workspace/library-root";
type LibraryGroup={id:string;name:string;libraryRoot:string};
import {Sheet} from "../../components/ui";
import {nativeAuthBridge} from '../../utils/bridge';
import {MakeAdminCard} from './MakeAdmin';
import {BenchmarkUI,BenchmarkLayer} from '../data/BenchmarkUI';

type SettingsTab = 'basic' | 'festivals';

class SettingsController extends AdminSettingsUiController {
  bench:BenchmarkUI;
  declare state:any;declare props:any;working=false;limitTimer:any;hotTimer:any;poll:any;stopped=false;loaded=false;saveTimers=new Map<string,ReturnType<typeof setTimeout>>();
  data:any={usageToday:0,usageMonth:0,sph:{url:"",usageToday:0}};models:string[]=["gemini-3.8-flash","whisper-1"];
  constructor(readonly settingsTab:SettingsTab,readonly user:any,theme:string,readonly onLogout:()=>void,readonly back:(people?:boolean)=>void){super();this.props={theme};this.state={...this.state,keyTail:"",tokTail:"",mState:"none",sState:"none",urlEditing:false,urlInput:"",errorMessage:"",sError:"",limitInput:"200"};this.bench=new BenchmarkUI('AdminSettings',user);this.bench.changed=()=>this.onChange();this.bench.say=m=>this.say(m);}
  benchmarkValues(){return this.bench?.values()||{};}
  act(work:()=>Promise<unknown>){return uiAction(this,work);}
  sync(d:any){this.data=d;this.setState({keyTail:d.keyTail,tokTail:d.sph.tokenTail,model:d.model,asr:d.transcribeModel,limit:d.dailyLimit,limitInput:String(d.dailyLimit),mState:d.modelTested?"ok":"none",sState:d.sph.tested?"ok":d.sph.tokenSet?"untested":"none",mMs:(d.modelTestMs/1000).toFixed(1),sMs:(d.sph.testMs/1000).toFixed(1)});}
  async loadModels(){const ai=nativeAuthBridge()?.ai,m=ai?await ai.models():await api('/admin/ai-settings/models');this.models=[...new Set([this.data.model,this.data.transcribeModel,...m.models])];this.onChange();}
  syncHot(d:any){this.setState({hotInput:String(d.sharesThreshold),hotSaved:d.sharesThreshold});}
  async saveFeedback(key:string,work:()=>Promise<unknown>){clearTimeout(this.saveTimers.get(key));this.setState({[key]:'saving'});try{await work();if(this.stopped)return;this.setState({[key]:'saved'});this.saveTimers.set(key,setTimeout(()=>{this.setState({[key]:''});this.saveTimers.delete(key);},2000));}catch(e){this.setState({[key]:'bad'});throw e;}}
  riseTimer:any;
  syncRise(d:any){this.setState({risePlaysInput:String(d.plays),riseTimesInput:String(d.times)});}
  async load(){const [ai,hot,rise,groups]=await Promise.all([api('/admin/ai-settings'),api('/admin/hot-settings'),api('/admin/rise-settings'),api<LibraryGroup[]>('/groups')]);this.sync(ai);this.syncHot(hot);this.syncRise(rise);this.libGroups=groups;await this.loadModels();this.loaded=true;this.onChange();}
  // 11-04 共享素材库 card: one row per group. Path problems stay on the row in red instead of a toast.
  libGroups:LibraryGroup[]=[];libSaving=false;
  async saveLibrary(group:LibraryGroup){
    if(this.libSaving)return;
    const checked=checkLibraryRoot(String(this.state.libInput??''));
    if(checked.problem){this.setState({libErr:checked.problem});return;}
    const finish=beginButtonFeedback();let ok=false;
    this.libSaving=true;this.setState({libErr:''});
    try{
      const saved=await api<{libraryRoot:string}>('/groups/'+encodeURIComponent(group.id)+'/library',{method:'PATCH',body:{libraryRoot:checked.value}});
      ok=true;this.libGroups=this.libGroups.map(g=>g.id===group.id?{...g,libraryRoot:saved.libraryRoot}:g);
      if(this.stopped)return;
      this.setState({libEdit:null});this.say(group.name+(saved.libraryRoot?'的共享素材库存好了，组里的好麦会自动用它':'的共享素材库清掉了'));
    }catch(e){
      if((e as HttpError).status===401){await invalidateSession();this.onLogout();return;}
      if(!this.stopped)this.setState({libErr:(e as Error).message||'没存上，再试一次'});
    }finally{this.libSaving=false;finish(ok);if(!this.stopped)this.onChange();}
  }
  libraryValues(){
    const s=this.state;
    return {libraryNote:'组长在自己的“我的账号”里也能改本组的；空着保存就是清掉',libraryGroups:this.libGroups.map(g=>{const editing=s.libEdit===g.id;return {
      id:g.id,name:g.name,label:g.name+'的共享素材库',showing:!editing,editing,pathText:g.libraryRoot||'还没设置',pathCls:g.libraryRoot?'':'unset',
      edit:()=>this.setState({libEdit:g.id,libInput:g.libraryRoot,libErr:''}),input:editing?s.libInput??'':'',
      setInput:(e:any)=>this.setState({libInput:e.target.value,libErr:''}),save:()=>void this.saveLibrary(g),cancel:()=>this.setState({libEdit:null,libErr:''}),
      hasErr:editing&&!!s.libErr,err:editing?s.libErr:'',
    };})};
  }
  private timeoutNotice=new PollTimeoutNotice();
  async start(){
    this.stopped=false;startClock(this);
    if(this.settingsTab==='festivals'){await this.bench.start();return;}
    await this.act(()=>this.load());
    if(this.stopped)return;
    this.poll=setInterval(this.pollOnce,15000);document.addEventListener('visibilitychange',this.pollOnce);
  }
  // 11-09: no polling while 好麦 is minimized or hidden; one refresh when it comes back.
  pollOnce=()=>{if(!document.hidden&&!this.stopped&&!this.working&&!this.state.keyEditing&&!this.state.tokEditing&&!this.limitTimer&&!this.hotTimer)void this.act(async()=>{try{const [ai,hot]=await Promise.all([api('/admin/ai-settings',{timeoutMs:20000}),api('/admin/hot-settings',{timeoutMs:20000})]);this.sync(ai);this.syncHot(hot);this.timeoutNotice.success();}catch(e){if(!this.timeoutNotice.failure(e,m=>this.say(m)))throw e;}});};
  stop(){this.stopped=true;this.bench.stop();stopClock(this);clearTimeout(this.limitTimer);clearTimeout(this.hotTimer);clearTimeout(this.riseTimer);for(const timer of this.saveTimers.values())clearTimeout(timer);clearInterval(this.poll);document.removeEventListener('visibilitychange',this.pollOnce);this.state.keyInput="";this.state.tokInput="";}
  async update(body:any){this.sync(await api("/admin/ai-settings",{method:"PUT",body}));}
  async saveSecret(kind:"key"|"token"){
    const value=String(kind==="key"?this.state.keyInput:this.state.tokInput).trim();if(value.length<8)throw Error(kind==="key"?"钥匙看着不完整，再贴一次":"口令看着不完整，再贴一次");
    this.setState(kind==="key"?{keyInput:""}:{tokInput:""});
    await this.update(kind==="key"?{key:value}:{sph:{token:value}});this.setState(kind==="key"?{keyEditing:false}:{tokEditing:false});this.say(kind==="key"?"钥匙存好了，点“试一下”看通没通":"口令存好了，点“试一下”看通没通");
    if(kind==="key")await this.loadModels();
  }
  async test(kind:"model"|"sph"){
    const ai=nativeAuthBridge()?.ai;if(!ai){this.onChange();return;}
    if(kind==="model"&&!this.data.keySet)throw Error("先贴钥匙");if(kind==="sph"&&!this.data.sph.tokenSet)throw Error("先贴口令");
    this.setState(kind==="model"?{mState:"testing",errorMessage:""}:{sState:"testing",sError:""});
    try{const r=await ai.test({kind});this.sync(await api("/admin/ai-settings"));this.setState(kind==="model"?{mState:r.ok?'ok':'bad',mMs:Number.isFinite(r.ms)?(r.ms/1000).toFixed(1):'',errorMessage:r.ok?'':r.message}:{sState:r.ok?'ok':'bad',sMs:Number.isFinite(r.ms)?(r.ms/1000).toFixed(1):'',sError:r.ok?'':r.message});}
    catch(e){this.setState(kind==="model"?{mState:"bad",errorMessage:(e as Error).message}:{sState:"bad",sError:(e as Error).message});throw e;}
  }
  renderVals(){const v:any=super.renderVals(),s=this.state,d=this.data,run=(f:()=>Promise<unknown>)=>()=>void this.act(f);
    Object.assign(v,clockValues(),{userName:this.user.name,openManage:goManage,toAdmin:()=>this.back(),keySave:run(()=>this.saveSecret("key")),tokSave:run(()=>this.saveSecret("token")),models:this.models.map(v=>({v})),asrModels:this.models.filter(v=>v===s.asr||/whisper|transcrib|asr/i.test(v)).map(v=>({v})),setModel:(e:any)=>void this.act(()=>this.update({model:e.target.value})),setAsr:(e:any)=>void this.act(()=>this.update({transcribeModel:e.target.value})),usedToday:d.usageToday.toLocaleString("en-US"),usedMonth:d.usageMonth.toLocaleString("en-US"),usageTop:d.usageTop?`最多的是 ${d.usageTop.name}，今天 ${d.usageTop.count} 次`:"今天还没有调用",sphToday:d.sph.usageToday,sphUrl:d.sph.url,testModel:run(()=>this.test("model")),testSph:run(()=>this.test("sph")),editUrl:()=>this.setState({urlEditing:true,urlInput:d.sph.url}),limitStr:s.limitInput,
      setLimit:(e:any)=>{const value=e.target.value;clearTimeout(this.saveTimers.get('pmLimitSaveState'));this.setState({limitInput:value,pmLimitSaveState:'editing'});clearTimeout(this.limitTimer);this.limitTimer=setTimeout(()=>{this.limitTimer=null;const n=Number(value);if(Number.isInteger(n)&&n>0&&n<=100000)void this.act(()=>this.saveFeedback('pmLimitSaveState',()=>this.update({dailyLimit:n})));else{this.setState({pmLimitSaveState:'bad'});this.say("每天上限要填 1 到 100000 的整数");}},500);}});
    v.toPeople=()=>this.back(true);
    v.showEditingNav=editingNavigation();v.openEditing=goEditing;
    const saveText=(state:string)=>(({editing:'等你改好…',saving:'正在保存…',saved:'已保存',bad:'没存上，改一下再试'} as Record<string,string>)[state]||'改好自动保存');
    const loaded=this.settingsTab==='festivals'?this.bench.loaded:this.loaded;
    Object.assign(v,{pmLoaded:loaded,pmLoading:!loaded,pmModelState:s.mState,pmSphState:s.sState,pmSaveState:s.pmSaveState,pmLimitSaveState:s.pmLimitSaveState,pmLimitSaveText:saveText(s.pmLimitSaveState)});
    v.pmConfigSaveState=s.pmConfigSaveState;v.pmConfigSaveText=saveText(s.pmConfigSaveState);
    v.setModel=(e:any)=>void this.act(()=>this.saveFeedback('pmConfigSaveState',()=>this.update({model:e.target.value})));
    v.setAsr=(e:any)=>void this.act(()=>this.saveFeedback('pmConfigSaveState',()=>this.update({transcribeModel:e.target.value})));
    v.hotThresholdStr=s.hotInput??'5';v.hotSaveState=s.hotSaveState||saveText(s.pmSaveState);
    v.setHotThreshold=(e:any)=>{
      const value=e.target.value;clearTimeout(this.saveTimers.get('pmSaveState'));this.setState({hotInput:value,hotSaveState:'',pmSaveState:'editing'});clearTimeout(this.hotTimer);
      const save=()=>{
        if(this.stopped)return;
        if(this.working){this.hotTimer=setTimeout(save,200);return;}
        this.hotTimer=null;const n=Number(value);
        if(value.trim()===''||!Number.isInteger(n)||n<0||n>100000){this.setState({hotSaveState:'要填 0 到 100000 的整数'});return;}
        void this.act(()=>this.saveFeedback('pmSaveState',async()=>{const saved=await api('/admin/hot-settings',{method:'PUT',body:{sharesThreshold:n}});if(this.state.hotInput===value)this.syncHot(saved);this.say('爆款门槛存好了');}));
      };this.hotTimer=setTimeout(save,500);
    };
    v.nativeHint=nativeAuthBridge()?.ai?'':'请在好麦里打开设置页再试';
    v.risePlaysStr=s.risePlaysInput??'500';v.riseTimesStr=s.riseTimesInput??'3';v.riseSaveState=s.riseSaveState||'改好自动保存';
    const editRise=(field:string,value:string)=>{this.setState({[field]:value,riseSaveState:'等你改好…'});clearTimeout(this.riseTimer);this.riseTimer=setTimeout(()=>{const plays=Number(this.state.risePlaysInput),times=Number(this.state.riseTimesInput);if(!this.state.risePlaysInput?.trim()||!this.state.riseTimesInput?.trim()||!Number.isInteger(plays)||plays<50||plays>100000||times<1.5||times>20){this.setState({riseSaveState:'播放填50–100000的整数，倍数填1.5–20'});return;}const snapshot=JSON.stringify([plays,times]);this.setState({riseSaveState:'正在保存…'});void api('/admin/rise-settings',{method:'PUT',body:{plays,times}}).then(()=>{if(!this.stopped&&JSON.stringify([Number(this.state.risePlaysInput),Number(this.state.riseTimesInput)])===snapshot)this.setState({riseSaveState:'已保存'});}).catch(e=>{if(!this.stopped)this.setState({riseSaveState:e.message});});},500);};
    v.setRisePlays=(e:any)=>editRise('risePlaysInput',e.target.value);v.setRiseTimes=(e:any)=>editRise('riseTimesInput',e.target.value);
    if(s.mState==="bad")v.mRes=s.errorMessage;if(s.sState==="bad")v.sRes=s.sError;
    if(s.mState==="ok"&&d.providerMode==="mock")v.mRes="连接通了，服务器当前仍强制使用示例稿";
    Object.assign(v,this.bench.values(),this.libraryValues());return v;
  }
}
export function AdminSettingsPage({settingsTab='basic',user,theme,onLogout,onBack,onExperience}:{settingsTab?:SettingsTab;user:any;theme:string;onLogout:()=>void;onBack:(people?:boolean)=>void;onExperience?:()=>void}){
  const [me,setMe]=useState(false);
  const [,render]=useReducer(n=>n+1,0),controller=useRef<SettingsController>();controller.current ||=new SettingsController(settingsTab,user,theme,onLogout,onBack);const c=controller.current;c.props.theme=theme;c.onChange=render;
  useEffect(()=>{void c.start();return()=>c.stop();},[c]);const s=c.state;
  const vals=c.renderVals();
  const companyHeader=useCompanyHeader(()=>setMe(true));
  const companyBasic=companyHeader&&settingsTab==='basic';
  const settingsPageHead=companyHeader&&(settingsTab==='festivals'
    ? <CompanyPageHead title="节日日历" section="设置" description="节日提醒和爆款里的节日条按这里来" metric={<><b>{c.bench.data.items.length}</b> 个节日</>}/>
    : <CompanyPageHead title="基本设置" section="设置" description="仿写、听写、视频号解析、起量和做片的设置"/>);
  const view=<AdminSettingsView v={{...vals,settingsTab,settingsPageHead,standaloneHeader:!companyHeader,avatarUser:user,makeSettings:<MakeAdminCard/>,experienceSettings:<ExperienceSettings/>,openPerf:onExperience,openMe:()=>setMe(true),...(companyBasic?{pmLoaded:false,pmLoading:false}:{})}}/>;
  return <>{companyBasic?<div className="g4-settings-frame">{view}</div>:view}
    {companyBasic&&<CompanySystemSettings v={vals} theme={theme}/>}
    <div className={"hb"+(theme==="dark"?" theme-dark":"")} style={{minHeight:0,paddingBottom:0}}><BenchmarkLayer ui={c.bench}/>{me&&<Sheet title="我的账号" sub={user.name+" · 管理员"} onClose={()=>setMe(false)} footer={<button className="bp sm" onClick={()=>void c.act(async()=>{await api("/auth/logout",{method:"POST"});onLogout();})}>退出登录</button>}><AvatarEditor user={user} say={message=>c.say(message)}/><p className="note">{user.phone}</p></Sheet>}</div>{s.urlEditing&&<div className={"hb"+(theme==="dark"?" theme-dark":"")} style={{minHeight:0}}><Sheet title="换视频号解析地址" onClose={()=>c.setState({urlEditing:false})} footer={<button className="bp sm" onClick={()=>void c.act(async()=>{await c.update({sph:{url:s.urlInput}});c.setState({urlEditing:false});})}>存好地址</button>}><label className="fld">解析地址<input className="in" aria-label="视频号解析地址" value={s.urlInput} onChange={e=>c.setState({urlInput:e.target.value})}/></label></Sheet></div>}</>;
}
