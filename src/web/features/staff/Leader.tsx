import '../../styles/data/overview-slot.css';
import {OverviewData} from '../company/CompanyBoard';
import {CompanyHeaderSummary,useCompanyHeader,useCompanyDashboardSnapshot} from '../../hooks/company-header-context';
import {companyPaths as p} from '../../utils/company-navigation';
import {useCompanyHot} from '../../hooks/company-hot';
import {CompanyHotWall} from '../company/CompanyHotWall';
import {CompanyCloneProgress} from '../company/CompanyCloneProgress';
import { useRef, useState, useEffect } from "react";
import { AvatarEditor } from "../../components/Avatar";
import { LeaderView } from "../../generated/LeaderView";
import { useDashboard } from "../../hooks/dashboard";
import { Sheet } from "../../components/ui";
import { api } from "../../utils/api";
import { buttonFeedback } from "../motion/motion-feedback";
import type { CurrentUser } from "../../../shared/schema";
import {MakeSourceCounts} from '../make/MakeSourceCounts';
import {GroupAccountTalents} from '../talent/AccountTalent';
import {BenchmarkLayer} from '../data/BenchmarkUI';
import {useLeaderWaveCounts} from './leader-wave-counts';
export function LeaderPage({
  user,
  theme,
  onLogout,
  path=p.overview,
}: {
  user: CurrentUser;
  theme: string;
  onLogout: () => void;
  path?:string;
}) {
  const [toast, setToast] = useState(""),
    [me, setMe] = useState(false),
    timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (text: string) => {
    setToast(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 2600);
  };
  const onOverview=path===p.overview,onPeople=path===p.people;
  const companyHeader=useCompanyHeader(()=>setMe(true));
  const {bench,showingHot,values:hot}=useCompanyHot('Leader',user,path,say);
  const dashboard = useDashboard({user,theme,onLogout,say,enabled:onOverview||onPeople||showingHot});
  useCompanyDashboardSnapshot(dashboard.loaded?dashboard.data:undefined);
  const waveRef=useLeaderWaveCounts(dashboard.data.period,dashboard.v.wave,onOverview);
  const contentReady=path===p.benchmarks?bench.loaded:path===p.clone||dashboard.loaded;
  bench.assign=item=>{dashboard.close();bench.set({assign:item,pick:null,modal:null});};
  const bs=bench.state;
  const closeAll=()=>{dashboard.close();bench.close();bench.set({assign:null,pick:null});};
  const assign=bs.assign?{hasAssign:true,as:{...bs.assign,img:bs.assign.image||bs.assign.coverUrl,product:bs.assign.title,account:['对标',bs.assign.platform==='douyin'?'抖音':bs.assign.platform==='wechat'?'视频号':'拖进来的',bs.assign.author].filter(Boolean).join(' · '),shares:bs.assign.currentStats?.shares?.raw||'—'},pickList:dashboard.data.members.filter(m=>m.status==='active'&&m.role==='member').sort((a,b)=>(a.make+a.ready+a.jy)-(b.make+b.ready+b.jy)||a.name.localeCompare(b.name,'zh-CN',{numeric:true})).map(m=>({name:m.name,ini:m.name.slice(-1),hint:'手上 '+(m.make+m.ready+m.jy)+' 条',sel:bs.pick===m.id,cls:bs.pick===m.id?'on':'',pick:()=>bench.set({pick:m.id})})),asCls:!bs.pick||bench.working?'off':'',asBtn:bench.working?'正在登记':bs.pick?'派给'+dashboard.data.members.find(m=>m.id===bs.pick)?.name:'派给他',doAssign:bench.run(async()=>{if(!bs.pick||bench.working)return;bench.working=true;bench.changed();try{await api('/benchmarks/'+bs.assign.id+'/assign',{method:'POST',body:{assigneeId:bs.pick}});closeAll();say('派好了');await bench.load();}finally{bench.working=false;bench.changed();}})}:{};
  const externalHot=!!companyHeader&&showingHot;
  const externalView=!!companyHeader&&(onOverview||showingHot);
  const generatedView=<LeaderView
        v={{
          ...dashboard.v,...hot,...assign,waveRef,closeAll,standaloneHeader:!companyHeader,
          aliveTickerValue:companyHeader&&onOverview?undefined:dashboard.v.aliveTickerValue,
          pmLoaded:contentReady,pmLoading:!contentReady&&!externalView,
          perfWaiting:path===p.benchmarks&&!bench.loaded,pmPageTab:onPeople?'people':showingHot?'hot':'overview',
          leaderShowOverview:onOverview&&!companyHeader,
          showPublishHero:false,
          overviewBoard:null,leaderShowHot:showingHot&&!externalHot,
          ...(externalHot?{isBenchmarkDetail:false}:{}),
          groupPeople:onPeople?<GroupAccountTalents key={location.search} people={dashboard.data.members} today={dashboard.loaded&&dashboard.data.period==='day'} user={user} theme={theme}/>:null,
          avatarUser: user,
          hasToast: !!toast,
          toast,
          openMe: () => setMe(true),
          makeSources: <MakeSourceCounts data={dashboard.data} onRestored={dashboard.reload}/>,
        }}
      />;
  return (
    <>
      {(onOverview||showingHot)&&<CompanyHeaderSummary><span>{dashboard.v.lampText}</span></CompanyHeaderSummary>}
      {externalView?<div className="g2-view-mount">{generatedView}</div>:generatedView}
      {companyHeader&&onOverview&&<OverviewData user={user} dashboard={dashboard} waveRef={waveRef} festivalReminders={hot.festivalReminders}/>}
      {externalHot&&(path===p.clone?<CompanyCloneProgress admin={false} settings={false}/>:<CompanyHotWall admin={false} dashboard={dashboard} bench={bench} isLibrary={path===p.benchmarks}/>)}
      <div className={dashboard.v.themeClass} style={{ minHeight: 0, paddingBottom: 0 }}>
        {dashboard.layer}
        <BenchmarkLayer ui={bench}/>
        {me && (
          <Sheet
            title="我的账号"
            sub={user.name + " · " + user.groupName + " · 组长"}
            onClose={() => setMe(false)}
            footer={
              <button
                className="bp sm"
                onClick={() =>
                  void buttonFeedback(() => api("/auth/logout", { method: "POST" }))
                    .then(onLogout)
                    .catch((e) => say(e.message))
                }
              >
                退出登录
              </button>
            }
          >
            <AvatarEditor user={user} say={say}/>
            <p className="note">{user.phone}</p>
          </Sheet>
        )}
      </div>
    </>
  );
}
