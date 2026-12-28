import {useClone,cloneWorkspaceValues} from '../clone/CloneEntry';
import {perfPageBegin} from '../../utils/perf';
import { useContext, useEffect, useRef, useReducer, useState,useCallback } from "react";
import { MainView } from "../../generated/MainView";
import { WorkspaceController } from "../workspace/WorkspaceController";
import { AvatarEditor, useAvatarMedia } from "../../components/Avatar";
import { Sheet } from "../../components/ui";
import {BrandConfirmSheet} from '../publish/BrandConfirm';
import { logoutRequest } from "../../utils/api";
import type { CurrentUser } from "../../../shared/schema";
import {DigitalController} from "../digital/DigitalController";
import {memberNav,memberRoute,setDigitalCount,hasDigitalHuman,type MemberRoute} from "../../utils/navigation";
import {AliveGridFrame} from "../data/AliveMotion";
import {useWorkbenchVideoRead,videoNumber,videoReadProblemMessage,videoTime} from '../../hooks/video-read';
import {PublishSegments} from '../motion/WorkspaceMotion';
import {SelectionPublishRows} from '../publish/CommentSelection';
import {LoginArrivalContext} from '../auth/LoginDoor';
import {lazyPage,preloadQuietly,PageWait} from '../../lazy-page';
import {MemberStuckStrip} from './MemberStuckStrip';
// 11-09: the other member pages load on first use (or quietly after the workbench is up).
const TeamPage=lazyPage(()=>import('./Team'),m=>m.TeamPage);
const HotPage=lazyPage(()=>import('../hot/Hot'),m=>m.HotPage);
const ExtractPage=lazyPage(()=>import('../digital/Extract'),m=>m.ExtractPage);
const DataPage=lazyPage(()=>import('../data/Data'),m=>m.DataPage);
const CopyLibraryPage=lazyPage(()=>import('../clone/CopyLibrary'),m=>m.CopyLibraryPage);
const DigitalPage=lazyPage(()=>import('../digital/DigitalPage'),m=>m.DigitalPage,p=>(<PageWait theme={p.controller.props?.theme}/>));
const MakePage=lazyPage(()=>import('../make/MakePage'),m=>m.MakePage);
const routePages:Partial<Record<MemberRoute,{preload():Promise<unknown>}>>={copy:CopyLibraryPage,team:TeamPage,clone:TeamPage,hot:HotPage,extract:ExtractPage,data:DataPage,digital:DigitalPage,remix:MakePage,dedup:MakePage};
/** Start fetching the page this address opens on, before the member page first renders. */
export function preloadMemberRoute(route:MemberRoute){void routePages[route]?.preload().catch(()=>{});}
/** After the first page is up: fetch the rest one by one, so switching pages stays instant. */
export function preloadMemberPages(teamLead:boolean){return preloadQuietly([HotPage,DataPage,ExtractPage,DigitalPage,MakePage,...(teamLead?[TeamPage]:[])].map(p=>p.preload));}
export function MemberPage({
  user,
  theme,
  onLogout,
}: {
  user: CurrentUser;
  theme: string;
  onLogout: () => void;
}) {
  const [, rerender] = useReducer((n) => n + 1, 0),
    controller = useRef<WorkspaceController>();
  const arrival=useContext(LoginArrivalContext);
  controller.current ||= new WorkspaceController(user, theme, onLogout, () => arrival?.take('/workspace'));
  const c = controller.current;
  c.props.theme=theme;
  useClone();
  const avatar = useAvatarMedia(user);
  const digitalEnabled=!!c.dto?.config.enableDigitalHuman&&hasDigitalHuman();
  const [digitalN,setDigitalN]=useState(0),digitalController=useRef<DigitalController>();
  digitalController.current ||= new DigitalController(theme);
  const d=digitalController.current;d.props={theme};d.onChange=rerender;d.onCount=n=>{setDigitalCount(n);setDigitalN(n);};d.mockAllowed=()=>!!c.dto?.config.enableMock;
  d.identity=()=>{const common:any=c.renderVals();return {clock:common.clock,dateText:common.dateText,userName:common.userName,groupName:common.groupName,userAvatar:avatar.src,openMe:common.openMe,memberNav:memberNav("digital",navigate,digitalEnabled,!!user.teamLead)};};
  d.onNavigate=(dest:string)=>navigate((dest==="home"?"workbench":dest) as MemberRoute);
  useEffect(()=>{if(!digitalEnabled){setDigitalCount(0);setDigitalN(0);return;}d.start();return ()=>d.stop();},[d,digitalEnabled]);
  const images = useRef<HTMLInputElement>(null),
    [external, setExternal] = useState("");
  const [route,setRoute]=useState<MemberRoute>(memberRoute);
  const videoReadError=useCallback((message:string)=>c.say(message),[c]);
  const videoRead=useWorkbenchVideoRead(route==='workbench',videoReadError,c.dto?.accounts);
  const navigate=(next:MemberRoute)=>{
    perfPageBegin(next);
    if(next==="digital"&&(!hasDigitalHuman()||(c.dto&&!c.dto.config.enableDigitalHuman)))next="workbench";
    if((next==="team"||next==="clone")&&!user.teamLead)next="workbench";
    const path=['digital','hot','data','copy','extract','remix','dedup','team','clone'].includes(next)?'/workspace/'+next:'/workspace';
    const query=new URLSearchParams(location.search);query.delete('make');query.delete('person');if(next!=='hot')query.delete('dataVideo');const search=query.size?'?'+query.toString():'';
    if(location.pathname!==path||location.search!==search)history.pushState({},"",path+search);
    setRoute(next);c.setState({sheet:null,extra:null});
    if(next==="submit")c.renderVals().openSubmit();
    if(next==="publish")c.renderVals().openPublishNav();
    window.scrollTo({top:0,behavior:"instant"});
  };
  c.onChange = rerender;
  useEffect(()=>{const reload=()=>void c.act(()=>c.load());window.addEventListener('haomai:clone-registered',reload);return()=>window.removeEventListener('haomai:clone-registered',reload);},[c]);
  c.pickImages = () => images.current?.click();
  useEffect(() => {
    if(route==='data'){if(!c.dto)void c.act(()=>c.load());return;}
    if(route==="hot"||route==="extract"||route==='copy')return;
    c.start();
    return () => c.stop();
  }, [c,route]);
  useEffect(()=>{
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const settle=()=>{if(document.hidden||reduced.matches){c.clearCardScans();rerender();}};
    document.addEventListener('visibilitychange',settle);reduced.addEventListener('change',settle);
    return()=>{document.removeEventListener('visibilitychange',settle);reduced.removeEventListener('change',settle);};
  },[c]);
  useEffect(()=>{
    const openSheet=(route:MemberRoute)=>{
      if(route==='publish')c.openReviewSheet();
      if(route==='submit')c.renderVals().openSubmit();
    };
    const changed=()=>{
      const next=memberRoute();
      setRoute(next);
      c.setState({sheet:null});
      openSheet(next);
    };
    openSheet(memberRoute());
    window.addEventListener('popstate',changed);
    return ()=>window.removeEventListener('popstate',changed);
  },[c]);
  // 11-29 桌面巡检 A：点“发布”“交给剪辑”是在工作台上弹窗；弹窗打开过、关上以后，页签和网址回到工作台，
  // 不然顶栏下划线一直停在“发布 / 交给剪辑”。
  const sheetNow=c.state.sheet,sheetOpened=useRef(false);
  useEffect(()=>{
    if(route!=='publish'&&route!=='submit'){sheetOpened.current=false;return;}
    if(sheetNow){sheetOpened.current=true;return;}
    if(!sheetOpened.current)return;
    sheetOpened.current=false;
    if(['/workspace/publish','/workspace/submit'].includes(location.pathname))history.replaceState({},'','/workspace'+location.search);
    setRoute('workbench');
  },[route,sheetNow]);
  useEffect(()=>{if(route==="digital"&&c.dto&&!digitalEnabled){history.replaceState({},"","/workspace"+location.search);setRoute("workbench");}},[route,c.dto,digitalEnabled]);
  useEffect(()=>{if((route==="team"||route==="clone")&&!user.teamLead){history.replaceState({},"","/workspace"+location.search);setRoute("workbench");}},[route,user.teamLead]);
  const withStrip=(page:React.ReactNode)=><><MemberStuckStrip theme={theme} route={route}/>{page}</>;
  if((route==="team"||route==="clone")&&user.teamLead)return withStrip(<TeamPage tab={route} user={user} theme={theme} onLogout={onLogout} navigate={navigate} digitalEnabled={digitalEnabled}/>);
  if(route==="hot")return withStrip(<HotPage user={user} theme={theme} onLogout={onLogout} navigate={navigate} onSubmit={doc=>{navigate("submit");c.setState({picked:false,subDoc:doc});}}/>);
  if(route==="extract")return withStrip(<ExtractPage user={user} theme={theme} onLogout={onLogout} navigate={navigate}/>);
  if(route==='data')return withStrip(<DataPage user={user} theme={theme} onLogout={onLogout} onNavigate={navigate} digitalEnabled={digitalEnabled}/>);
  if(route==='copy')return withStrip(<CopyLibraryPage user={user} theme={theme} navigate={navigate} digitalEnabled={digitalEnabled}/>);
  const v:any = c.renderVals(),
    s = c.state;
  cloneWorkspaceValues(c,v);
  v.avatarUser=user;
  v.pmPageTab=route+':'+s.tab;
  v.memberNav=memberNav(route,navigate,digitalEnabled,!!user.teamLead);v.openDigital=()=>navigate("digital");v.digitalN=String(digitalN);v.hasDigitalN=digitalN>0;
  v.openHot=()=>navigate("hot");
  const {showReading:reading,needsScan:scan,playing,summary:sum}=videoRead,ready=!!sum?.readCount&&(!reading||playing)&&!scan;
  const scanProblem=videoRead.state?.problems.find(p=>p.result==='scan_required'||p.result==='not_logged_here');
  Object.assign(v,{readRunning:reading,readPlaying:playing,readAnimationClass:playing?'B-play':'',readScan:scan,readReady:ready,readReadyNoBridge:ready&&!videoRead.host,readWaiting:!reading&&!scan&&!ready,readProgress:videoRead.done,readWidth:videoRead.percent+'%',readScanHint:videoRead.state?.problems.map(videoReadProblemMessage).join('；')||'',videoYesterday:videoNumber(sum?.yesterdayPlays),videoRiseCount:videoNumber(sum?.riseCount),videoReadTime:videoTime(sum?.readAt),hasVideoReadBridge:!!videoRead.host,noVideoReadBridge:!videoRead.host,goVideoData:()=>navigate('data'),readVideoData:()=>void videoRead.read(),scanVideoData:()=>scanProblem&&void videoRead.scan(scanProblem.accountId)});
  return withStrip(
    <>
      {route==="digital"&&digitalEnabled?<DigitalPage controller={d} user={user}/>:route==='remix'||route==='dedup'?<AliveGridFrame><MakePage user={user} theme={theme} page={route} workspace={c.dto}
        nav={memberNav(route,navigate,digitalEnabled,!!user.teamLead)} openMe={()=>c.setState({extra:'me'})}
        navigate={page=>navigate((page==='home'?'workbench':page) as MemberRoute)} addToPublish={ids=>c.addMadeToPublishReview(ids)}/></AliveGridFrame>:<MainView v={v} />}
      <input
        hidden
        ref={images}
        type="file"
        accept="image/jpeg,image/png"
        multiple
        aria-label="上传产品截图"
        onChange={(e) => {
          const files = [...(e.target.files || [])];
          e.target.value = "";
          void c.act(() => c.uploadShots(files));
        }}
      />
      <div className={v.themeClass} style={{ minHeight: 0, paddingBottom: 0 }}>
        {s.extra === "me" && (
          <Sheet
            title="我的账号"
            sub={user.name + " · " + user.groupName + " · " + (user.teamLead ? "小组长" : "组员")}
            onClose={() => c.setState({ extra: null })}
            footer={
              <button
                className="bp sm"
                onClick={() =>
                  void c.act(async () => {
                    await logoutRequest();
                    onLogout();
                  })
                }
              >
                退出登录
              </button>
            }
          >
            <AvatarEditor user={user} say={message=>c.say(message)}/>
            <p className="note">{user.phone}</p>
          </Sheet>
        )}
        {s.extra === "external" && (
          <Sheet
            title="别处看到的爆款"
            sub="贴文字、截图，或者把视频拖进来"
            onClose={() => c.setState({ extra: null })}
            footer={
              <button
                className="bp sm"
                onClick={() => void c.act(() => c.externalHot(external))}
              >
                打开仿写 / 改写
              </button>
            }
          >
            <textarea
              className="in"
              rows={8}
              aria-label="爆款原文"
              value={external}
              onChange={(e) => setExternal(e.target.value)}
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  void c.act(() =>
                    c.externalHot("", [...e.clipboardData.files]),
                  );
                }
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void c.act(() => c.externalHot("", [...e.dataTransfer.files]));
              }}
            />
          </Sheet>
        )}
        {s.brandConfirm&&<BrandConfirmSheet value={s.brandConfirm} onBack={()=>c.setState({brandConfirm:null})}/>}
        {s.publishTakeOut&&<Sheet title={'把这 '+s.publishTakeOut.ids.length+' 条都拿出发布单？'} sub="会回到工作台原来的日期里，可以再加。" onClose={()=>c.setState({publishTakeOut:null})}
          footer={<span className="publish-result-actions">
            <button className="bs sm" onClick={()=>c.setState({publishTakeOut:null})}>先留着</button>
            <button className="bp sm" onClick={()=>c.confirmTakeOutAll()}>都拿出来</button>
          </span>}>
          <p>正在发的、已经排了定时的、已经发出去的不会动。</p>
        </Sheet>}
        {s.publishRemoval&&<Sheet title="从发布单拿掉这条？" sub={s.publishRemoval.name} onClose={()=>{if(!c.busy)c.setState({publishRemoval:null});}}
          footer={<span className="publish-result-actions">
            <button className="bs sm" disabled={c.busy} onClick={()=>c.setState({publishRemoval:null})}>先留着</button>
            <button className="bp sm" disabled={c.busy} onClick={()=>void c.act(()=>c.confirmPublishRemoval())}>确定拿掉</button>
          </span>}>
          <p>这条上次发到一半，视频号上可能已经发出去了。拿掉以后，发布单里就不会再提醒你核对了。</p>
        </Sheet>}
        {s.absenceConfirmation&&<Sheet title="确认视频号上没有这条？" sub={s.absenceConfirmation.text} onClose={()=>c.setState({absenceConfirmation:null})}
          footer={<span className="publish-result-actions"><button className="bs sm" disabled={s.absenceConfirmation.busy} onClick={()=>c.setState({absenceConfirmation:null})}>再看看</button><button className="bp sm" disabled={s.absenceConfirmation.busy} onClick={()=>void c.confirmAbsent()}>{s.absenceConfirmation.unlockOnly?'没有，解锁':'没有，重发'}</button></span>}>{null}</Sheet>}
        {s.extra === "publish-error" && !s.absenceConfirmation && (
          <Sheet
            title={v.failureTitle}
            className="publish-result"
            sub={v.failureSub}
            onClose={() => void c.act(() => c.finish())}
            footer={
              <span className="publish-result-actions">
                <button className="bs sm" onClick={() => void c.act(() => c.finish())} disabled={v.working}>
                  知道了
                </button>
                {v.retryFailedCount > 0 && (
                  <button className="bp sm" onClick={v.retryFailed} disabled={v.working}>
                    再发这 {v.retryFailedCount} 条
                  </button>
                )}
              </span>
            }
          >
            <PublishSegments rows={v.runRows} finished={v.pmRunFinish}/>
            <SelectionPublishRows rows={v.runRows} enabled={v.commentSelectionEnabled}/>
          </Sheet>
        )}
      </div>
    </>
  );
}
