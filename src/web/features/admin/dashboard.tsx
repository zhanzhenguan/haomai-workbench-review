import {compareVideoPlays} from '../../../shared/video-data-ranking';
import {editingNavigation,goEditing,goManage} from '../../utils/navigation';
import {companyPaths} from '../../utils/company-navigation';
import {PollTimeoutNotice} from '../../utils/poll-timeout';
import {NeedsYouLook,visibleNeedsIssues} from '../overview/NeedsYouLook';
import {actionableIssue,queueNotice} from '../../../shared/core/dashboard';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {LoginArrivalContext,PrefetchedReadContext} from '../../auth/LoginDoor';
import { beginButtonFeedback } from "../motion/motion-feedback";
import {PollSignal} from '../../utils/page-motion-state';
import {goPage,videoNumber,videoTime} from '../../utils/video-read';
import {
  api,
  clockParts,
  copyText,
  dateText,
  HttpError,
} from "../../utils/api";
import { Sheet, useClock } from "../motion/ui";
import type { CurrentUser } from "../../../shared/schema";
import {hotItemTitle} from "../../../shared/video-name";
import type {
  Dashboard,
  Hot,
  Issue,
  Member,
  Period,
} from "../../../shared/core/dashboard";
import type {AliveRecord,Battle} from '../data/AliveMotion';
const fmt = (n: number) => n.toLocaleString("en-US");
const dashboardArc=(index:number,total:number)=>{
  const angle=total>1?-34+68*index/(total-1):0;
  return 'rotateY('+angle+'deg) translateZ(240px) rotateY('+(-angle)+'deg)';
};
const plabels = { day: "今天", week: "本周", month: "本月" };
const previous = { day: "比昨天", week: "比上周", month: "比上月" };
const ini = (name: string) => name.match(/\d+$/)?.[0] || name.slice(-1);
const emptyDashboard: Dashboard = {
  now: 0,
  period: "day",
  start: 0,
  end: 0,
  groupName: "",
  members: [],
  groups: [],
  total: { sub: 0, pub: 0, make: 0, ready: 0, jy: 0, rate: 0, plays: 0 },
  issues: [],
  hot: [],
  hotThreshold: 5,
  idle: [],
  remindIds: [],
  series: {
    labels: [],
    cap: "近 7 天",
    groups: [],
    sub: [],
    pub: [],
    plays: [],
    rate: [],
  },
  stuck: 0,
  online: 0,
  people: 0,
};
const scroll = (selector: string) =>
  document.querySelector(selector)?.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth",
    block: "start",
  });
const lastSeen = (time: number | null, now: number) => {
  if (time === null) return "还没登录";
  const d = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
  const date = d.format(time),
    today = d.format(now);
  const clock = clockParts(new Date(time)).slice(0, 2).join(":");
  return date === today
    ? clock
    : date === d.format(now - 86400000)
      ? "昨天 " + clock
      : date.slice(5).replace("-", "/") + " " + clock;
};
export function useDashboard({
  user,
  theme,
  onLogout,
  say,
  setPersonnelFilter,
  onOldAccounts,
  enabled = true,
  team = false,
}: {
  user: CurrentUser;
  theme: string;
  onLogout: () => void;
  say: (text: string) => void;
  setPersonnelFilter?: (filter: string) => void;
  onOldAccounts?: () => void;
  enabled?: boolean;
  team?: boolean;
}) {
  const date = useClock();
  const [producerIssue,setProducerIssue]=useState<Issue|null>(null);
  const [returnedIssue,setReturnedIssue]=useState<Issue|null>(null);
  const [view, setView] = useState(()=>{try{return localStorage.getItem("haomai.leader.memberView")==="team"?"team":"person";}catch{return "person";}});
  const pickView=(value:string)=>{setView(value);try{localStorage.setItem("haomai.leader.memberView",value);}catch{}};
  const arrival=useRef(useContext(LoginArrivalContext));
  const prefetched=useRef(useContext(PrefetchedReadContext));
  const initial=enabled&&!team?prefetched.current?.peek<Dashboard>('/dashboard?period=day'):undefined;
  const [data, setData] = useState<Dashboard>(initial??emptyDashboard),
    [loaded, setLoaded] = useState(initial!==undefined),
    [error, setError] = useState(""),
    [readFailed, setReadFailed] = useState(false),
    [period, setPeriod] = useState<Period>("day");
  const [sort, setSort] = useState<keyof Member | null>(null),
    [tab, setTab] = useState("all"),
    [drawer, setDrawer] = useState<string | null>(null),
    [preview, setPreview] = useState<string | null>(null),
    [assign, setAssign] = useState<string | null>(null),
    [pick, setPick] = useState<string | null>(null),
    [hover, setHover] = useState<string | null>(null),
    [hoverBar, setHoverBar] = useState<string | null>(null),
    [hoverG, setHoverG] = useState<string | null>(null),
    [group, setGroup] = useState<string | null>(null),
    [scrub, setScrub] = useState(0),
    [idleOpen, setIdleOpen] = useState(false),
    [issuesOpen, setIssuesOpen] = useState(false),
    [allHot, setAllHot] = useState(false),
    [hotKind,setHotKind] = useState('all'),
    [working, setWorking] = useState(false),
    [resolvedReceipt,setResolvedReceipt]=useState<Issue|null>(null);
  const resolvedTimer=useRef<ReturnType<typeof setTimeout>>();
  useEffect(()=>()=>clearTimeout(resolvedTimer.current),[]);
  const busy = useRef(false),
    motionPoll=useRef(new PollSignal()),
    requestId = useRef(0),
    periodRef = useRef(period);
  periodRef.current = period;
  const timeoutNotice=useRef(new PollTimeoutNotice());
  const reload = useCallback(async (background=false) => {
    const request = ++requestId.current;
    try {
      const path=(team ? "/team?period=" : "/dashboard?period=") + periodRef.current;
      const read=()=>api<Dashboard>(path,{timeoutMs:background?20_000:undefined});
      const result = await (arrival.current?.take<Dashboard>(path)??prefetched.current?.take(path,read)??read());
      if (team) Object.assign(result, {groups:[],hot:[],idle:[],series:emptyDashboard.series,stuck:0,online:0});
      // Posters load on visibility; the opened player owns video loading and cancellation.
      if (request === requestId.current) {
        timeoutNotice.current.success();setData(result);
        motionPoll.current.success();
        setLoaded(true);
        setError("");
        setReadFailed(false);
      }
    } catch (e) {
      if (request !== requestId.current) return;
      const showReadError = (message: string) => {
        setError(message);
        if (message) setReadFailed(true);
      };
      if((e as HttpError).code!=="TIMEOUT")motionPoll.current.failure();
      if ((e as HttpError).status === 401) onLogout();
      else if(!background||!timeoutNotice.current.failure(e,showReadError))showReadError((e as Error).message);
    }
  }, [user.id,team]);
  const firstPrefetch=useRef(!!prefetched.current);
  useLayoutEffect(()=>{
    if(enabled&&firstPrefetch.current)void reload();
  },[enabled,period,reload]);
  useEffect(() => {
    if(!enabled)return;
    if(!firstPrefetch.current)void reload();
    firstPrefetch.current=false;
    // 11-09: like the workbench, no polling while 好麦 is minimized or hidden; one refresh when it comes back.
    const poll = () => { if (!document.hidden) void reload(true); };
    window.addEventListener("haomai:hot-list-changed",poll);
    const timer = setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);window.removeEventListener("haomai:hot-list-changed",poll);
      document.removeEventListener("visibilitychange", poll);
      requestId.current++;
    };
  }, [enabled, period, reload]);
  const run = async (action: () => Promise<void>) => {
    if (busy.current) return;
    const finish = beginButtonFeedback();
    let succeeded = false;
    busy.current = true;
    setWorking(true);
    try {
      await action();
      succeeded = true;
    } catch (e) {
      say((e as Error).message);
    } finally {
      busy.current = false;
      setWorking(false);
      finish(succeeded);
    }
  };
  const close = () => {
    if (busy.current) return;
    setDrawer(null);
    setProducerIssue(null);
    setPreview(null);
    setAssign(null);
    setPick(null);
    setIdleOpen(false);
    setIssuesOpen(false);
  };
  const resolveIssue = (issue: Issue) =>
    void run(async () => {
      await api("/dashboard/resolutions", {
        method: "POST",
        body: { key: issue.key, fingerprint: issue.fingerprint },
      });
      clearTimeout(resolvedTimer.current);
      setResolvedReceipt(issue);
      resolvedTimer.current=setTimeout(()=>setResolvedReceipt(null),750);
      await reload();
      say("已记为处理过，情况变化会再出现");
    });
  const pickGroup = (id: string | null, toggle = false) => {
    const value = toggle && group === id ? null : id;
    setGroup(value);
    setPersonnelFilter?.(
      data.groups.find((g) => g.id === value)?.name || "全部",
    );
  };
  const goIssue = (issue: Issue) => {
    if(issue.action === "returned"){setReturnedIssue(issue);return;}
    if(issue.action === "producer"){setProducerIssue(issue);return;}
    if (issue.action === "member") {
      setDrawer(issue.targetId || null);
      return;
    }
    if (issue.action === "group") {
      pickGroup(issue.groupId || null);
      return;
    }
    if (issue.action === "old") {
      if(onOldAccounts){close();onOldAccounts();return;}
      setGroup(null);
      setPersonnelFilter?.("旧版");
      scroll("#people");
      return;
    }
    if (issue.action === "idle") {
      setIdleOpen(true);
      return;
    }
    resolveIssue(issue);
  };
  const issueValues = (issue: Issue) => ({
    ...issue,
      id: issue.key,
    cls: issue.resolved ? "done" : "",
    kind: issue.resolved ? "" : issue.kind,
    act: issue.resolved ? "已处理" : issue.act,
    btnCls: issue.resolved ? "off" : "",
    canResolve: !issue.resolved && issue.action !== "resolve" && issue.action !== "producer",
    go: () => {
      if (!issue.resolved) goIssue(issue);
    },
    resolve: () => resolveIssue(issue),
  });
  const openIssues = data.issues.filter((i) => !i.resolved&&actionableIssue(i)),
    first = openIssues[0];
  const firstValue = resolvedReceipt?{...issueValues(resolvedReceipt),pmState:'done'}:first
    ? issueValues(first)
    : {
        kind: "",
        title: "都处理完了",
        sub: "有新的会出现在这里",
        big: "都处理完了",
        go: () => {},
        resolve: () => {},
      };
  const sendMessages = (members: Member[]) =>
    void run(async () => {
      if (!members.length) {
        say("没人要催");
        return;
      }
      await copyText(members.map((m) => m.msg).join("\n\n"));
      await api(team ? "/team/nudges" : "/dashboard/nudges", {
        method: "POST",
        body: {
          messages: members.map((m) => ({ targetId: m.id, text: m.msg })),
        },
      });
      await reload();
      say(
        members.length === 1
          ? "已复制，去微信发给" + members[0].name
          : "已复制给 " +
              members.map((m) => m.name).join("、") +
              " 的话，去微信群里发",
      );
    });
  const exportIt = () =>
    void run(async () => {
      const response = await fetch("/api/dashboard/export?period=" + period, {
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("表格没导出，请重新登录或稍后重试");
      const blob = await response.blob(),
        url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = "好麦" + plabels[period] + "报表.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(plabels[period] + "的表格导出了");
    });
  const memberScale = Math.max(
      1,
      ...data.members.map((m) =>
        Math.max(m.sub, m.make + m.ready + m.jy + m.pub),
      ),
    ),
    groupScale = Math.max(
      1,
      ...data.groups.map((g) =>
        Math.max(g.sub, g.make + g.ready + g.jy + g.pub),
      ),
    );
  const widths = (m: Pick<Member,'make'|'ready'|'jy'|'pub'>, scale: number) => ({
    w1: ((m.make / scale) * 100).toFixed(1),
    w2: ((m.ready / scale) * 100).toFixed(1),
    w3: ((m.jy / scale) * 100).toFixed(1),
    w4: ((m.pub / scale) * 100).toFixed(1),
  });
  const order = { bad: 0, warn: 1, ok: 2 };
  const personRows = data.members
    .filter((m) => tab !== "watch" || m.kind !== "ok")
    .slice()
    .sort((a, b) =>
      team && !sort && (a.id===user.id || b.id===user.id) ? Number(b.id===user.id)-Number(a.id===user.id) : sort
        ? (sort === "yesterdayPlays" ? compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays) : sort === "rate"
            ? Number(a[sort]) - Number(b[sort])
            : Number(b[sort]) - Number(a[sort])) ||
          a.name.localeCompare(b.name, "zh-CN", {numeric:team})
        : order[a.kind] - order[b.kind] ||
          a.name.localeCompare(b.name, "zh-CN", {numeric:team}),
    )
    .map((m, k) => ({
      ...m,
      yesterdayValue:m.yesterdayPlays??null,
      yesterdayPlays:videoNumber(m.yesterdayPlays),
      dataReadTime:m.dataReadAt?videoTime(m.dataReadAt):'今天还没拿',
      isRow:true,isHead:false,
      name:team&&m.id===user.id?m.name+"（我）":m.name,
      avCls:team&&m.id===user.id?"me":"",
      pmOnline:m.status==='active'&&m.lastSeenAt!==null&&m.lastSeenAt>=data.now-60*60000,
      ...widths(m, memberScale),
      ini: team&&m.id===user.id?"我":ini(m.name),
      pillCls: m.kind,
      rate: m.rate + "%",
      line2:
        (m.teamLead ? "小组长 · " : "") + m.accounts.length +
        " 个号 · " +
        (lastSeen(m.lastSeenAt, data.now).startsWith("昨天")
          ? lastSeen(m.lastSeenAt, data.now) + " 在线"
          : "最后在线 " + lastSeen(m.lastSeenAt, data.now)),
      lineM:
        "交了 " +
        m.sub +
        " · 已发 " +
        m.pub +
        " 帖 · " +
        m.accounts.length +
        " 个号",
      cSub: m.sub === 0 ? "z" : sort === "sub" ? "hi" : "",
      cMake: m.make === 0 ? "z" : sort === "make" ? "hi" : "",
      cReady: m.ready === 0 ? "z" : sort === "ready" ? "hi" : "",
      cJy: m.jy === 0 ? "z" : sort === "jy" ? "hi" : "",
      cPub: m.pub === 0 ? "z" : sort === "pub" ? "hi" : "",
      cRate: sort === "rate" ? "hi" : m.rate === 0 ? "z" : "",
      on: drawer === m.id ? "on" : "",
      delay: 300 + k * 50,
      open: () => setDrawer(m.id),
    }));
  const hasTeams = data.members.some(m=>m.teamLead);
  const blocks = data.members.filter(m=>m.teamLead).map(lead=>({id:lead.id,title:lead.name+" 的小组",ms:personRows.filter(m=>m.id===lead.id||m.teamLeadId===lead.id).sort((a,b)=>Number(b.id===lead.id)-Number(a.id===lead.id))}));
  blocks.push({id:"unassigned",title:"没分小组",ms:personRows.filter(m=>!m.teamLead&&!data.members.some(lead=>lead.teamLead&&lead.id===m.teamLeadId))});
  if(sort==='yesterdayPlays')blocks.sort((a,b)=>compareVideoPlays(data.teamPlays?.[a.id],data.teamPlays?.[b.id])||a.id.localeCompare(b.id));
  const teamScale = Math.max(1,...blocks.map(block=>block.ms.reduce((n,m)=>n+m.sub,0)));
  const rows = !team && user.role==="leader" && hasTeams && view==="team" ? blocks.flatMap(block=>{
    if(!block.ms.length)return [];
    const sum=(key:"sub"|"make"|"ready"|"jy"|"pub"|"publishedCohort"|"eligibleCohort")=>block.ms.reduce((n,m)=>n+Number(m[key]||0),0);
    const teamPlays=data.teamPlays?.[block.id]??null;
    const total={sub:sum("sub"),make:sum("make"),ready:sum("ready"),jy:sum("jy"),pub:sum("pub"),rate:sum("eligibleCohort")?Math.round(sum("publishedCohort")/sum("eligibleCohort")*100):0,plays:0,yesterdayPlays:teamPlays===null?'—':videoNumber(teamPlays)};
    const watchCount=block.ms.filter(m=>m.kind!=="ok").length;
    return [{...total,...widths(total,teamScale),id:"team:"+block.id,isHead:true,isRow:false,title:block.title,line2:block.ms.length+" 人"+(watchCount?" · "+watchCount+" 人要盯":""),rate:total.rate+"%",delay:300},...block.ms];
  }) : personRows;
  const maxSub = Math.max(1, ...data.members.map((m) => m.sub));
  const waveSelected = data.members.find(m => m.id === drawer)
    ?? data.members.find(m => m.sub === maxSub)
    ?? data.members[0];
  const wave = data.members.map((m, k) => {
    const h = Math.max(18, Math.round((m.sub / maxSub) * 230));
    return {
      id:m.id,
      arc:dashboardArc(k,data.members.length),
      name: team&&m.id===user.id?"我":m.name,
      tag: m.tag,
      sub: m.sub,
      pub: m.pub,
      h,
      g: m.rate,
      d: 200 + k * 70,
      mk: m.kind === "ok" ? "" : m.kind,
      cls: hoverBar === m.id || drawer === m.id ? "on" : "",
      countSelected: waveSelected?.id === m.id,
      countText: `${m.pub}/${m.sub}`,
      tip: hoverBar === m.id,
      tipY: h + 50,
      aria: `${m.name}，交了 ${m.sub} 条，已发 ${m.pub} 帖，${m.tag}`,
      enter: () => setHoverBar(m.id),
      leave: () => setHoverBar(null),
      open: () => {
        setDrawer(m.id);
        setHoverBar(null);
      },
    };
  });
  const groups = data.groups.map((g, k) => ({
    ...g,
    ...widths(g, groupScale),
    ini: g.name.slice(0, 1),
    sub: fmt(g.sub),
    pub: fmt(g.pub),
    rate: g.rate + "%",
    rateCls: g.rate < 25 ? "low" : "",
    sel: group === g.id,
    on: group === g.id || hoverG === g.id ? "on" : "",
    delay: 300 + k * 60,
    pick: () => pickGroup(g.id, true),
  }));
  const publishedRows=user.role==='admin'?data.groups:data.members;
  const aliveRecords:AliveRecord[]=publishedRows.map(row=>({key:row.id,name:row.name,count:row.pub}));
  const aliveBattle:Battle|undefined=loaded&&(data.publishDay||data.period==='day')?{
    total:data.publishDay?.published??data.total.pub,planned:data.publishDay?.planned,now:data.now,
    rank:data.publishDay?.rows?.map(row=>({id:row.id,name:row.name,count:row.published}))||publishedRows.map(row=>({id:row.id,name:row.name,count:row.pub}))
  }:undefined;
  const clusters = data.groups.map((g, k) => ({
    id:g.id,
    arc:dashboardArc(k,data.groups.length),
    name: g.name,
    tag: g.tag,
    sub: fmt(g.sub),
    pub: fmt(g.pub),
    rate: g.rate + "%",
    mk: g.kind,
    sel: group === g.id,
    cls:
      (group === g.id || hoverG === g.id ? "on" : "") +
      (group !== null && group !== g.id ? " dim" : ""),
    tip: hoverG === g.id,
    tipY:
      Math.round((Math.max(0, ...g.members.map((m) => m.sub)) / maxSub) * 230) +
      60,
    aria: `${g.name}，交了 ${g.sub} 条，已发 ${g.pub} 帖，${g.tag}`,
    bars: g.members.map((m, j) => ({
      id:m.id,
      label:m.name+" · 已发 "+m.pub+" / 交了 "+m.sub,
      h: Math.max(10, Math.round((m.sub / maxSub) * 230)),
      g: m.rate,
      d: 200 + k * 160 + j * 30,
    })),
    pick: () => pickGroup(g.id, true),
    enter: () => setHoverG(g.id),
    leave: () => setHoverG(null),
  }));
  const flat = data.series.groups.flat(),
    cmax = Math.max(1, ...flat) * 1.06,
    cmin = Math.min(0, ...flat) * 0.8,
    yOf = (n: number) => 196 - ((n - cmin) / (cmax - cmin)) * 192;
  const lines = data.series.groups.map((values, k) => ({
    id:data.groups[k]?.id,
    name: data.groups[k]?.name,
    last: fmt(values.at(-1) || 0),
    d:
      "M" +
      values
        .map(
          (v, i) =>
            ((i * 1000) / Math.max(1, values.length - 1)).toFixed(1) +
            " " +
            yOf(v).toFixed(1),
        )
        .join(" L"),
    y: (yOf(values.at(-1) || 0) / 200) * (212 / 240) * 100,
    cls: group === data.groups[k]?.id ? "on" : group !== null ? "dim" : "",
  }));
  const labelOrder = lines
    .map((_, i) => i)
    .sort((a, b) => lines[a].y - lines[b].y);
  let prevY = -9;
  for (const i of labelOrder) {
    lines[i].y = Math.max(lines[i].y, prevY + 9);
    prevY = lines[i].y;
  }
  if (prevY > 88) for (const l of lines) l.y -= prevY - 88;
  const filteredHot=data.hot.filter(h=>hotKind==='all'||(hotKind==='traffic'?h.traffic:!h.traffic));
  const showHot = allHot ? filteredHot : filteredHot.slice(0, 6),
    hot = showHot.map((h, k) => ({
      ...h,
      product:hotItemTitle(h),
      productLabel:h.traffic?'流量':h.product||'未标产品',
      shares: fmt(h.shares),
      plays: fmt(h.plays),
      alt: h.account + " " + h.product + " 封面",
      tagCls: h.n <= 3 ? "gold" : "",
      delay: 500 + k * 80,
      still: !(hover === h.id && h.video),
      playing: hover === h.id && !!h.video,
      scrubPct: hover === h.id ? Math.round(scrub * 100) : 0,
      enter: () => {
        setHover(h.id);
        setScrub(0);
      },
      leave: () => {
        setHover(null);
        setScrub(0);
      },
      scrubMove: (ev: React.MouseEvent<HTMLElement>) => {
        const rect = ev.currentTarget.getBoundingClientRect(),
          x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
          video = ev.currentTarget.querySelector("video");
        if (video?.duration) video.currentTime = x * video.duration;
        setScrub(x);
      },
      open: () => {
        setPreview(h.id);
        setHover(null);
      },
      assign: () => {
        setAssign(h.id);
        setPick(null);
        setHover(null);
      },
    }));
  const previewSource = data.hot.find((h) => h.id === preview),
    assignSource = data.hot.find((h) => h.id === assign);
  const previewValue = previewSource
    ? {
        ...previewSource,
        product:hotItemTitle(previewSource),
        shares: fmt(previewSource.shares),
        likes: fmt(previewSource.likes),
        plays: fmt(previewSource.plays),
        hasVideo: !!previewSource.video,
        noVideo: !previewSource.video,
        assign: () => {
          setPreview(null);
          setAssign(previewSource.id);
          setPick(null);
        },
        share: () =>
          void run(async () => {
            await copyText(
              `这条值得仿写：${previewSource.product}\n${previewSource.account} · ${previewSource.group}\n转发：${previewSource.shares} · 播放：${previewSource.plays}\n开头：${previewSource.open}`,
            );
            await api("/dashboard/shares", {
              method: "POST",
              body: { videoId: previewSource.id },
            });
            setPreview(null);
            say("分享内容复制好了，发给四个组长看");
          }),
      }
    : {};
  const dp = data.members.find((m) => m.id === drawer);
  const d = dp
    ? {
        ...dp,
        canNudge: !team || dp.id!==user.id,
        ini: ini(dp.name),
        pillCls: dp.kind,
        line:
          dp.groupName +
          " · " +
          (dp.teamLead ? "小组长" : dp.role === "leader" ? "组长" : "组员"+(dp.teamLeadName?" · 跟"+dp.teamLeadName:"")) +
          " · 最后在线 " +
          lastSeen(dp.lastSeenAt, data.now),
        subLabel: plabels[period] + "交了",
        accN: dp.accounts.length,
        accs: dp.accounts,
        hasFilms: dp.films.length > 0,
        noFilms: dp.films.length === 0,
        filmCap: dp.films.length ? "封面就是第一帧" : "",
        last: dp.lastNudgeAt
          ? "上次催他：" +
            new Intl.DateTimeFormat("zh-CN", {
              timeZone: "Asia/Shanghai",
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            }).format(dp.lastNudgeAt)
          : "还没催过他",
        issues: data.issues
          .filter((i) => !i.resolved && !queueNotice(i) && i.targetId === dp.id)
          .map((i) => ({ ...i, resolve: () => resolveIssue(i) })),
      }
    : {};
  const spark = (values: number[]) => {
    const max = Math.max(...values, 1),
      min = Math.min(...values, 0);
    return (
      "M" +
      values
        .map(
          (v, i) =>
            ((i * 160) / Math.max(1, values.length - 1)).toFixed(1) +
            " " +
            (25 - ((v - min) / (max - min || 1)) * 22).toFixed(1),
        )
        .join(" L")
    );
  };
  const stats = (
    [
      ["交了", "sub"],
      ["已发", "pub"],
      ["发布率", "rate"],
      ["播放", "plays"],
    ] as const
  ).map(([label, key]) => {
    const values = data.series[key],
      a = values.at(-1) || 0,
      b = values.at(-2) || 0,
      diff = a - b;
    return {
      label,
      title: key === "rate" ? "这段时间交的片子里，已经发出去的比例" : "",
      value:
        key === "rate"
          ? a + "%"
          : key === "plays" && a >= 10000
            ? (a / 10000).toFixed(1).replace(/\.0$/, "") + " 万"
            : fmt(a),
      delta:
        diff === 0
          ? "跟" + previous[period].slice(1) + "一样"
          : previous[period] +
            " " +
            (diff > 0 ? "+" : "−") +
            fmt(Math.abs(diff)) +
            (key === "rate" ? " 个点" : ""),
      dcls: diff > 0 ? "up" : diff < 0 ? "down" : "",
      spark: spark(values),
    };
  });
  const pickable = data.members
    .filter(
      (m) =>
        m.status === "active" &&
        m.role === "member" &&
        m.id !== assignSource?.ownerId,
    )
    .sort(
      (a, b) =>
        a.make + a.ready + a.jy - (b.make + b.ready + b.jy) ||
        a.name.localeCompare(b.name, "zh-CN", {numeric:team}),
    );
  const needYouFirst=visibleNeedsIssues(data.issues,data.members,user.role,user.groupId).find(actionableIssue);
  const v = {
    aliveRecords,aliveBattle,aliveTickerLabel:user.role==="admin"?"全公司已发":"全组已发",aliveTickerValue:fmt(data.total.pub),aliveSeries:data.series.pub,
    pmLoaded:loaded,pmLoading:!loaded,pmScope:data.period,pmConnection:motionPoll.current.value(),pmSeries:data.series.groups,pmNames:data.groups.map(g=>g.name),
    noHot: filteredHot.length===0,
    hotEmptyText: data.hot.length?`当前范围的前 30 名里没有${hotKind==='traffic'?'流量视频':'带货视频'}`:`近 7 天还没有转发超过 ${data.hotThreshold} 次的片子`,
    themeClass: "hb" + (theme === "dark" ? " theme-dark" : ""),
    clock: clockParts(date).join(":"),
    dateText: dateText(date),
    meName: user.name,
    groupName: data.groupName,
    noop: () => {},
    stopProp: (ev: React.MouseEvent) => ev.stopPropagation(),
    hasWork: data.total.make > 0,
    lampText:
      (team ? "小组" : user.role === "admin" ? "全公司" : "全组") +
      "正在做 " +
      data.total.make +
      " 条",
    plabel: plabels[period],
    periods: (
      [
        ["day", "今天"],
        ["week", "本周"],
        ["month", "本月"],
      ] as const
    ).map(([key, label]) => ({
      label,
      sel: period === key,
      cls: period === key ? "on" : "",
      pick: () => setPeriod(key),
    })),
    bigNum: team ? String(data.total.pub) : String(data.total.pub).padStart(2, "0"),
    headB: plabels[period] + "交了 " + fmt(data.total.sub) + " 条",
    metas: (
      [
        ["make", "正在做"],
        ["ready", "可以发"],
        ["jy", "剪映里"],
      ] as const
    ).map(([key, label]) => ({
      label,
      n: data.total[key],
      cls: sort === key ? "on" : "",
      go: () => setSort(sort === key ? null : key),
    })),
    cols: (
      [
        ["sub", "交了"],
        ["make", "正在做"],
        ["ready", "可以发"],
        ["jy", "剪映里"],
        ["pub", "已发"],
        ["rate", "发布率"],
      ] as const
    ).map(([key, label]) => ({
      label,
      title: key === "rate" ? "这段时间交的片子里，已经发出去的比例" : "",
      sel: sort === key,
      cls: sort === key ? "on" : "",
      pick: () => setSort(sort === key ? null : key),
    })),
    rows,
    yesterdaySortCls:sort==='yesterdayPlays'?'on':'',yesterdaySorted:sort==='yesterdayPlays',sortYesterday:()=>setSort(sort==='yesterdayPlays'?null:'yesterdayPlays'),
    volumeSortCls:sort==='yesterdayPlays'?'on':'',volumeSort:sort==='yesterdayPlays',volumeClass:sort==='yesterdayPlays'?'by-volume':'',sortByVolume:()=>setSort(sort==='yesterdayPlays'?null:'yesterdayPlays'),
    hasTeams,
    views:[{id:"person",label:"按人"},{id:"team",label:"按小组"}].map(o=>({...o,sel:view===o.id,cls:view===o.id?"on":"",pick:()=>pickView(o.id)})),
    wave,
    waveDense:wave.some(person=>Array.from(person.name).length*13+8>260/Math.max(1,wave.length)),
    groups,
    clusters,
    stuckN: data.stuck,
    rateAll: data.total.rate,
    onlineN: data.online,
    peopleN: data.people,
    gBtns: [
      {
        label: "全公司",
        sel: group === null,
        cls: group === null ? "on" : "",
        pick: () => pickGroup(null),
      },
      ...data.groups.map((g) => ({
        label: g.name,
        sel: group === g.id,
        cls: group === g.id ? "on" : "",
        pick: () => pickGroup(g.id),
      })),
    ],
    lines,
    xl: data.series.labels,
    chartCap: data.series.cap,
    chartLabel:
      "各组每天发了多少，" +
      data.series.labels.join("、") +
      (group ? "，突出" + data.groups.find((g) => g.id === group)?.name : ""),
    needYouLook:<NeedsYouLook issues={data.issues} members={data.members} role={user.role} groupId={user.groupId} onIssue={goIssue} onAll={()=>setIssuesOpen(true)} renderPrimary={false}/>,
    needYouFirst:needYouFirst?issueValues(needYouFirst):null,
    hasTodo: openIssues.length > 0||!!resolvedReceipt,
    noTodo: openIssues.length === 0&&!resolvedReceipt,
    pmResolved:!!resolvedReceipt,
    todoHead: openIssues.length ? openIssues.length + " 件 · 急的在上面" : "",
    first: firstValue,
    todoRest: data.issues
      .filter((i) => !i.resolved&&actionableIssue(i)&&i.key !== first?.key)
      .slice(0, 3)
      .map(issueValues),
    firstBtn: firstValue.big,
    firstBtnCls: first ? "" : "off",
    remindText: data.remindIds.length
      ? "复制催发的话 · " + data.remindIds.length + " 人"
      : "没人要催",
    copyRemind: () =>
      sendMessages(data.members.filter((m) => data.remindIds.includes(m.id))),
    tableCap: plabels[period] + (team ? " · 你和你带的 "+Math.max(0,data.people-1)+" 个人 · 点一行看详情" : " · 点一行看详情，点表头排序"),
    tabs: [
      {
        label: "全部",
        n: data.members.length,
        sel: tab === "all",
        cls: tab === "all" ? "on" : "",
        pick: () => setTab("all"),
      },
      {
        label: "要盯的",
        n: data.members.filter((m) => m.kind !== "ok").length,
        sel: tab === "watch",
        cls: tab === "watch" ? "on" : "",
        pick: () => setTab("watch"),
      },
    ],
    exportIt,
    hot,
    hasPreview: !!previewSource,
    pv: previewValue,
    hasDrawer: !!dp,
    d,
    copyMsg: () => {
      if (dp && (!team || dp.id!==user.id)) sendMessages([dp]);
    },
    hasAssign: !!assignSource,
    as: assignSource
      ? { ...assignSource, shares: fmt(assignSource.shares) }
      : {},
    pickList: pickable.map((m) => ({
      name: m.name,
      ini: ini(m.name),
      hint: "手上 " + (m.make + m.ready + m.jy) + " 条",
      sel: pick === m.id,
      cls: pick === m.id ? "on" : "",
      pick: () => setPick(m.id),
    })),
    asCls: pick === null || working ? "off" : "",
    asBtn: working
      ? "正在登记"
      : pick
        ? "派给" + data.members.find((m) => m.id === pick)?.name
        : "派给他",
    doAssign: () => {
      if (!pick) {
        say("先选派给谁");
        return;
      }
      if (assignSource)
        void run(async () => {
          await api("/dashboard/assignments", {
            method: "POST",
            body: { videoId: assignSource.id, assigneeId: pick },
          });
          setAssign(null);
          setPick(null);
          say(
            "已派给" +
              data.members.find((m) => m.id === pick)?.name +
              "仿写“" +
              assignSource.product +
              "”",
          );
        });
    },
    statsCap: data.series.cap,
    stats,
    isIdle: idleOpen,
    idleTitle:
      data.issues.find((i) => i.key === "idle-accounts")?.title ||
      "没有停更的号",
    idle: data.idle,
    copyIdle: () =>
      void run(async () => {
        await copyText(
          data.idle
            .map((a) => `${a.group} · ${a.who} · ${a.acc}：${a.days}`)
            .join("\n"),
        );
        setIdleOpen(false);
        say("名单复制好了，发到组长群里");
      }),
    closeAll: close,
    openManage:goManage,
    showEditingNav:editingNavigation(),openEditing:goEditing,
    navOverview: () => window.scrollTo({ top: 0, behavior: "smooth" }),
    navMembers: () => scroll(user.role === "admin" ? "#people" : ".tbl"),
    navHot: () => scroll(".reel"),
    navAccounts: () => goPage(companyPaths.data),
    futureFeature: () => say("资料下发和花费按规格在后续期开放"),
    hotKinds:[['all','全部'],['commerce','带货'],['traffic','流量']].map(([key,label])=>({label,cls:hotKind===key?'on':'',sel:hotKind===key,pick:()=>setHotKind(key)})),
    toggleHot: () => setAllHot(!allHot),
    allHotLabel: allHot ? "收起" : "看全部",
    openIssues: () => setIssuesOpen(true),
    issuesKey: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setIssuesOpen(true);
      }
    },
  };
  const layer = (
    <>
      {returnedIssue&&<Sheet title={returnedIssue.title} sub="请按退回原因处理后重交" onClose={()=>setReturnedIssue(null)}>
        <div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{returnedIssue.details||returnedIssue.sub}</div>
      </Sheet>}
      {producerIssue&&<Sheet title={producerIssue.title} sub={producerIssue.sub} onClose={()=>setProducerIssue(null)} footer={<>
        {producerIssue.canUnblock&&<button className="bp sm" disabled={working} onClick={()=>void run(async()=>{await api('/admin/producer/jobs/'+producerIssue.jobId+'/unblock',{method:'POST'});setProducerIssue(null);await reload();say('已接续，回到出片队列');})}>管理员接续</button>}
        {producerIssue.canCancel&&<button className="link sm" disabled={working} onClick={()=>void run(async()=>{await api('/make/jobs/'+producerIssue.jobId+'/cancel',{method:'POST'});setProducerIssue(null);await reload();say('任务已取消');})}>取消任务</button>}
      </>}><details><summary>详情</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{producerIssue.details}</pre></details></Sheet>}

      {issuesOpen && (
        <Sheet
          title="要处理"
          sub="按今天查看，情况变化会重新出现"
          onClose={close}
        >
          <div className="kv">
            {data.issues.filter(i=>!queueNotice(i)).map((issue) => (
              <div key={issue.key} data-issue-key={issue.key}>
                <span>
                  {issue.title}
                  <small style={{ display: "block" }}>{issue.sub}</small>
                  {issue.details&&<details><summary>详情</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{issue.details}</pre></details>}
                </span>
                <button
                  className="link sm"
                  onClick={() => {
                    setIssuesOpen(false);
                    goIssue(issue);
                  }}
                >
                  {issue.act}
                </button>
                <button
                  className="link sm"
                  disabled={issue.resolved || working || issue.action === "producer"}
                  onClick={() => resolveIssue(issue)}
                >
                  {issue.resolved ? "已处理" : "处理过"}
                </button>
              </div>
            ))}
          </div>
        </Sheet>
      )}
      {error && (
        <Sheet
          title="看板还没读出来"
          onClose={() => setError("")}
          footer={
            <button className="bp sm" onClick={() => void reload()}>
              重新读取
            </button>
          }
        >
          <p className="note">{error}</p>
        </Sheet>
      )}
    </>
  );
  return { v, data, loaded, reload, close, layer, readFailed };
}
