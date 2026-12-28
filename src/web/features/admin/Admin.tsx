import '../../styles/data/overview-slot.css';
import {Experience,BackupAlert} from '../data/Experience';
import {CompanyHeaderSummary,useCompanyHeader,useCompanyDashboardSnapshot} from '../../hooks/company-header-context';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {OverviewData} from '../company/CompanyBoard';
import {Roster} from '../staff/Roster';
import {companyPaths as p} from '../../utils/company-navigation';
import {useCompanyHot} from '../../hooks/company-hot';
import {CompanyHotWall} from '../company/CompanyHotWall';
import {CompanyCloneProgress} from '../company/CompanyCloneProgress';
import {goPage} from '../../hooks/video-read';
import { useEffect, useRef, useState } from "react";
import { AvatarEditor } from "../../components/Avatar";
import { beginButtonFeedback, buttonFeedback } from "../motion/motion-feedback";
import { AdminView } from "../../generated/AdminView";
import { api, clockParts, copyText, HttpError } from "../../utils/api";
import { Sheet, useClock } from "../../components/ui";
import { useDashboard } from "../../hooks/dashboard";
import {AdminAuditList,readAdminAudit,type AuditLog} from './AdminAuditList';
import {BenchmarkLayer} from '../data/BenchmarkUI';
import {MakeSourceCounts} from '../make/MakeSourceCounts';
import { roleLabels } from "../../../shared/core/role-labels";
import type { CurrentUser, Person, Role } from "../../../shared/schema";
import {useAccountTalents,AccountTalentLine} from '../talent/AccountTalent';

function matchesGroupFilter(person:Person,label:string) {
  return label==='全部' || person.groupName===label || (label==='旧版' && person.old);
}

type Form = {
  id?: string;
  name: string;
  phone: string;
  groupId: string | null;
  role: Role;
  teamLead: boolean;
  teamLeadId: string | null;
  teamMemberIds: string[];
  status: "active" | "disabled";
  accs: string;
  err: string;
  errField: string;
};
type LoginCredential = {
  initialPassword: string;
  phone: string;
  loginUrl: string;
};
type Credential = LoginCredential & { user: Person };
const credentialText = (c: LoginCredential) =>
  `网址：${c.loginUrl}\n登录账号：${c.phone}\n初始密码：${c.initialPassword}`;
interface Token {
  id: string;
  deviceId: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
}
export function AdminPage({
  user,
  theme,
  onLogout,
  path=p.overview,
  search=location.search,
}: {
  user: CurrentUser;
  theme: string;
  onLogout: () => void;
  path?:string;
  search?:string;
}) {
  const date=useClock();
  const [people, setPeople] = useState<Person[]>([]),
    [groups, setGroups] = useState<{ id: string; name: string }[]>([]),
    [filter, setFilter] = useState("全部"),
    [q, setQ] = useState(""),
    [form, setForm] = useState<Form | null>(null),
    [created, setCreated] = useState<Credential | null>(null),
    [resetTarget, setResetTarget] = useState<Person | null>(null),
    [resetCredential, setResetCredential] = useState<LoginCredential | null>(
      null,
    ),
    [toast, setToast] = useState(""),
    [loadError, setLoadError] = useState(""),
    [loaded, setLoaded] = useState(false),
    [working, setWorking] = useState(false);
  const peopleView=path===p.people,perfView=path===p.experience,onOverview=path===p.overview;
  const accountTalents=useAccountTalents(user,0,peopleView);
  const [talentFilter,setTalentFilter]=useState(()=>new URLSearchParams(location.search).get('accountTalent')||'');
  const [extra, setExtra] = useState<
      "import" | "me" | "security" | "audit" | null
    >(null),
    [importFile, setImportFile] = useState<File | null>(null),
    [imported, setImported] = useState<Credential[] | null>(null),
    [extraError, setExtraError] = useState(""),
    [security, setSecurity] = useState<Person | null>(null),
    [tokens, setTokens] = useState<Token[]>([]),
    [logs, setLogs] = useState<AuditLog[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(),
    busy = useRef(false);
  const resetPw = resetCredential?.initialPassword || "";
  const [searchIds, setSearchIds] = useState<string[] | null>(null);
  const [perfContentReady,setPerfContentReady]=useState(false);
  const companyHeader=useCompanyHeader(()=>setExtra("me"));
  useEffect(()=>{
    setTalentFilter(new URLSearchParams(search).get('accountTalent')||'');
    setFilter(new URLSearchParams(search).get('filter')==='old'?'旧版':'全部');
    setQ('');
    setPerfContentReady(false);
  },[path,search]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (text: string) => {
    setToast(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 2600);
  };
  const {bench,showingHot,values:hot}=useCompanyHot("Admin",user,path,say);
  const dashboard = useDashboard({
    user,
    theme,
    onLogout,
    say,
    enabled:onOverview||showingHot,
    onOldAccounts:()=>goPage(p.people+'?filter=old'),
  });
  useCompanyDashboardSnapshot(dashboard.loaded?dashboard.data:undefined);
  const load = async () => {
    try {
      const [result, g] = await Promise.all([
        api<{ people: Person[] }>("/admin/users"),
        api<{ id: string; name: string }[]>("/groups"),
      ]);
      setPeople(result.people);
      if(loaded)accountTalents.reload();
      setGroups(g);
      setLoaded(true);
      setLoadError("");
    } catch (error) {
      if ((error as HttpError).status === 401) onLogout();
      else setLoadError((error as Error).message);
    }
  };
  useEffect(() => {
    if(peopleView)void load();
  }, [peopleView]);
  useEffect(() => {
    let active = true;
    setSearchIds(null);
    if (q.trim())
      void api<{ people: Person[] }>("/admin/users?q=" + encodeURIComponent(q))
        .then((result) => {
          if (active) setSearchIds(result.people.map((p) => p.id));
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [q]);
  const closeAll = () => {
    if (busy.current) return;
    setForm(null);
    setCreated(null);
    setResetTarget(null);
    setResetCredential(null);
    setExtra(null);
    setExtraError("");
    setImported(null);
    setImportFile(null);
    setSecurity(null);
    setTokens([]);
    setLogs([]);
    dashboard.close();
    bench.close();
  };
  const run = async (action: () => Promise<void | false>) => {
    if (busy.current) return;
    const finish = beginButtonFeedback();
    let succeeded = false;
    busy.current = true;
    setWorking(true);
    try {
      succeeded = (await action()) !== false;
    } catch (error) {
      say((error as Error).message);
    } finally {
      busy.current = false;
      setWorking(false);
      finish(succeeded);
    }
  };
  const openAdd = () => {
    setCreated(null);
    setForm({
      name: "",
      phone: "",
      groupId: groups[0]?.id || null,
      role: "member",
      teamLead:false,teamLeadId:null,teamMemberIds:[],
      status: "active",
      accs: "",
      err: "",
      errField: "",
    });
  };
  const edit = async (person: Person) => {
    try {
      const detail = await buttonFeedback(() => api<Person>("/admin/users/" + person.id));
      setForm({
        id: detail.id,
        name: detail.name,
        phone: detail.phone,
        groupId: detail.groupId,
        role: detail.role,
        teamLead:detail.teamLead,teamLeadId:detail.teamLeadId,
        teamMemberIds:people.filter(p=>p.teamLeadId===detail.id).map(p=>p.id),
        status: detail.status,
        accs: detail.accounts.join("、"),
        err: "",
        errField: "",
      });
    } catch (error) {
      say((error as Error).message);
    }
  };
  const setF = (patch: Partial<Form>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));
  const payload = (f: Form) => ({
    name: f.name.trim(),
    phone: f.phone.replace(/\s/g, ""),
    groupId: f.groupId,
    role: f.role,
    teamLead:f.teamLead,teamLeadId:f.role==="member"&&!f.teamLead?f.teamLeadId:null,
    ...(f.teamLead?{teamMemberIds:f.teamMemberIds}:{}),
    status: f.status,
    accounts: f.accs
      .split(/[、,，]/)
      .map((v) => v.trim())
      .filter(Boolean),
  });
  const save = () =>
    void run(async () => {
      if (!form) return;
      const f = form,
        input = payload(f);
      if (!input.name) {
        setF({ err: "还没填名字", errField: "name" });
        return false;
      }
      if (!/^1\d{10}$/.test(input.phone)) {
        setF({ err: "手机号是 11 位数字", errField: "phone" });
        return false;
      }
      try {
        const result = await api<{ user: Person } & Partial<LoginCredential>>(
          "/admin/users" + (f.id ? "/" + f.id : ""),
          { method: f.id ? "PATCH" : "POST", body: input },
        );
        if (f.id) {
          setForm(null);
          say(
            f.name +
              " 改好了：" +
              (groups.find((g) => g.id === f.groupId)?.name || "—") +
              " · " +
              (f.teamLead?"小组长":roleLabels[f.role]),
          );
        } else {
          setCreated({
            user: result.user,
            initialPassword: result.initialPassword!,
            phone: result.phone!,
            loginUrl: result.loginUrl!,
          });
          setFilter("全部");
          setQ("");
        }
        if(result.user.accountNotices?.length)say(result.user.accountNotices.join("、"));
        await load();
      } catch (error) {
        const e = error as HttpError;
        setF({
          err: e.message,
          errField:
            e.code === "PHONE_EXISTS"
              ? "phone"
              : e.data.fields?.[0]?.path?.includes("phone")
                ? "phone"
                : "name",
        });
        return false;
      }
    });
  const openSecurity = async () => {
    if (!form?.id) return;
    const finish = beginButtonFeedback();
    let succeeded = false;
    try {
      const detail = await api<Person>("/admin/users/" + form.id);
      const result = await api<{ tokens: Token[] }>(
        "/admin/users/" + form.id + "/tokens",
      );
      setSecurity(detail);
      setTokens(result.tokens);
      setForm(null);
      setExtra("security");
      succeeded = true;
    } catch (error) {
      say((error as Error).message);
    } finally {
      finish(succeeded);
    }
  };
  const resetAction = () =>
    void run(async () => {
      if (!resetTarget) return;
      if (!resetPw) {
        const result = await api<LoginCredential>(
          "/admin/users/" + resetTarget.id + "/reset-password",
          { method: "POST", body: {} },
        );
        setResetCredential(result);
      } else {
        await copyText(credentialText(resetCredential!));
        const name = resetTarget.name;
        setResetTarget(null);
        setResetCredential(null);
        say("新密码复制好了，发给" + name);
      }
    });
  const copyAccount = () =>
    void run(async () => {
      if (!created) return;
      await copyText(credentialText(created));
      const name = created.user.name;
      setCreated(null);
      setForm(null);
      say("账号和密码复制好了，发给" + name);
    });
  const formGroup = groups.find((g) => g.id === form?.groupId)?.name || "—";
  const lastSeen = (time: number | null) => {
    if (!time) return "还没登录";
    if (date.getTime() - time < 60000) return "在线";
    const same = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
    });
    const today = same.format(date),
      day = same.format(new Date(time));
    const yesterday = same.format(new Date(date.getTime() - 86400000));
    return (
      (day === today
        ? "今天 "
        : day === yesterday
          ? "昨天 "
          : day.slice(5).replace("-", "/") + " ") +
      clockParts(new Date(time)).slice(0, 2).join(":")
    );
  };
  const matched = people.filter(
    (p) =>
      !q ||
      (searchIds !== null
        ? searchIds.includes(p.id)
        : p.name.includes(q) ||
          p.phone.replaceAll("*", "").includes(q.replace(/\s/g, "")) ||
          p.accounts.join("、").includes(q)),
  );
  const talentAccounts=accountTalents.accounts.filter(a=>a.talentId===talentFilter);
  const talentAccountIds=new Set(talentAccounts.map(a=>a.id));
  const talentMatched=talentFilter?matched.filter(p=>(p.accountDetails||[]).some(a=>talentAccountIds.has(a.id))||talentAccounts.some(a=>a.ownerId===p.id)):matched;
  const visible=talentMatched.filter(person=>matchesGroupFilter(person,filter));
  const filters=["全部", ...groups.map(g=>g.name), "旧版"].map(label=>({
    label,
    sel:filter===label,
    cls:filter===label?"on":"",
    pick:()=>setFilter(label),
  }));
  const openSettings=()=>goPage(p.settings);
  const contentReady=peopleView?loaded:path===p.benchmarks?bench.loaded:
    onOverview||path===p.hot?dashboard.loaded:true;
  const externalHot=!!companyHeader&&showingHot;
  const externalView=!!companyHeader&&(onOverview||peopleView)||externalHot;
  const v = {
    ...dashboard.v,
    ...hot,
    aliveTickerValue:companyHeader&&onOverview?undefined:dashboard.v.aliveTickerValue,
    standaloneHeader:!companyHeader,
    pmLoaded:contentReady,
    pmLoading:!contentReady&&!externalView,
    perfWaiting:peopleView?!loaded:path===p.benchmarks&&!bench.loaded,
    pmPageTab:peopleView?'people':showingHot?'hot':'overview',
    adminShowOverview:onOverview&&!companyHeader,
    showPublishHero:false,
    overviewBoard:null,
    adminShowHot:showingHot&&!externalHot,
    ...(externalHot?{isBenchmarkDetail:false}:{}),
    adminShowPeople:peopleView&&!companyHeader,
    themeClass: "hb" + (theme === "dark" ? " theme-dark" : ""),
    meName:user.name,
    backupAlert:onOverview?<BackupAlert openSettings={openSettings}/>:null,
    avatarUser: user,
    openMe: () => setExtra("me"),
    makeSources: !peopleView ? <MakeSourceCounts data={dashboard.data} onRestored={dashboard.reload}/> : null,
    pplCap: <>{loaded?people.length+" 人 · 在线 "+people.filter(p=>p.online).length:"正在读取人员…"}{talentFilter&&<> · 只看 {accountTalents.talents.find(t=>t.id===talentFilter)?.name||'这位达人'} 的号 <button className="link sm" onClick={()=>{setTalentFilter('');const url=new URL(location.href);url.searchParams.delete('accountTalent');history.replaceState({},'',url);}}>看全部</button></>}{accountTalents.error&&<span role="alert"> · {accountTalents.error} <button className="link sm" onClick={accountTalents.reload}>重新读取达人</button></span>}</>,
    q,
    setQ: (ev: React.ChangeEvent<HTMLInputElement>) => setQ(ev.target.value),
    filters,
    people: visible.map((p, k) => ({
      id: p.id,
      name: p.name,
      ini:
        p.name === "[你的名字]"
          ? "管"
          : p.name.includes("组长")
            ? "组"
            : p.name.includes("某人")
              ? "人"
              : p.name.match(/\d+$/)?.[0] || p.name.slice(-1),
      phone: p.phone,
      status: p.status,
      accountCount: p.accounts.length,
      versionKnown: !!p.clientVersion,
      group: p.groupName || "—",
      role: p.teamLead?"小组长":roleLabels[p.role],
      leadTxt:p.teamLead?"带 "+p.teamSize+" 人":p.teamLeadName?"跟"+p.teamLeadName:"",
      roleCls:
        p.status === "disabled"
          ? "warn"
          : p.role === "admin"
            ? "ink"
            : p.role === "leader"
              ? "line"
              : "",
      accountLines: (p.accountDetails||p.accounts.map(name=>({id:'',name,shared:false,ownerName:"",suspected:[]}))).filter(a=>!talentFilter||talentAccountIds.has(a.id)).map(a=>{const account=accountTalents.accounts.find(row=>row.id===a.id);return {id:a.id,name:account?<AccountTalentLine account={account} talents={accountTalents.talents} theme={theme} save={accountTalents.save}/>:a.name,note:<>{[...(a.shared?[`· 和 ${a.ownerName} 一起用`]:[]),...a.suspected.map(x=>`· 和「${x.name}」（${x.ownerName} 名下）是同一个视频号，找管理员合并`)].join(" ")}</>};}),
      noAccounts: !p.accounts.length,
      accText: p.accounts.slice(0, 2).join("、") || "—",
      accMore: p.accounts.length > 2 ? " 等 " + p.accounts.length + " 个" : "",
      ver: p.clientVersion || "还没登录",
      old: p.old,
      last: p.status === "disabled" ? "已停用" : lastSeen(p.lastSeenAt),
      dot: p.online && p.status === "active" ? "on" : "",
      delay: 300 + k * 40,
      lineM:
        (p.groupName ? p.groupName + " · " : "") +
        (p.clientVersion || "还没登录") +
        (p.old ? " 旧版" : "") +
        " · " +
        (p.status === "disabled" ? "已停用" : lastSeen(p.lastSeenAt)),
      edit: () => void edit(p),
      reset: () => {
        setResetTarget(p);
        setResetCredential(null);
      },
    })),
    noPeople: loaded && !visible.length,
    openAdd,
    importList: () => {
      setForm(null);
      setExtra("import");
    },
    isAdd: !!form,
    closeAll,
    stopProp: (ev: React.MouseEvent) => ev.stopPropagation(),
    fm: {
      editing: !created,
      created: !!created,
      isNew: !form?.id,
      isEdit: !!form?.id,
      title: form?.id ? "编辑 " + form.name : "添加人员",
      sub: form?.id
        ? "改组、改身份、加视频号"
        : "建好后给他一个初始密码，第一次登录要改",
      name: form?.name || "",
      phone: form?.phone || "",
      accs: form?.accs || "",
      nameCls: form?.errField === "name" ? "bad" : "",
      phoneCls: form?.errField === "phone" ? "bad" : "",
      setName: (ev: React.ChangeEvent<HTMLInputElement>) =>
        setF({ name: ev.target.value, err: "", errField: "" }),
      setPhone: (ev: React.ChangeEvent<HTMLInputElement>) =>
        setF({ phone: ev.target.value, err: "", errField: "" }),
      setAccs: (ev: React.ChangeEvent<HTMLInputElement>) =>
        setF({ accs: ev.target.value }),
      groups: groups.map((g) => ({
        label: g.name,
        sel: form?.groupId === g.id,
        cls: form?.groupId === g.id ? "on" : "",
        pick: () => {if(g.id!==form?.groupId)setF({ groupId: g.id,teamLeadId:null,teamMemberIds:[] });},
      })),
      showLead:form?.role==="member"&&!form?.teamLead,
      showTeam:form?.role==="member"&&!!form?.teamLead,
      leads:[{id:null as string|null,name:"不跟",status:"active"},...people.filter(p=>p.id!==form?.id&&p.groupId===form?.groupId&&p.role==="member"&&p.teamLead&&(p.status==="active"||p.id===form?.teamLeadId))].map(p=>({label:p.name+(p.status==="disabled"?" · 已停用":""),sel:form?.teamLeadId===p.id,cls:form?.teamLeadId===p.id?"on":"",pick:()=>setF({teamLeadId:p.id})})),
      leadHint:people.some(p=>p.id!==form?.id&&p.groupId===form?.groupId&&p.role==="member"&&p.teamLead&&(p.status==="active"||p.id===form?.teamLeadId))?"一个人只跟一个小组长，只能选同一个组的":"这个组还没有小组长",
      team:people.filter(p=>p.id!==form?.id&&p.groupId===form?.groupId&&p.role==="member"&&!p.teamLead&&p.status==="active").map(p=>{const sel=!!form?.teamMemberIds.includes(p.id);return {id:p.id,label:p.name+(!sel&&p.teamLeadId&&p.teamLeadId!==form?.id?" · 跟"+p.teamLeadName:""),sel,cls:sel?"on":"",pick:()=>setF({teamMemberIds:sel?form!.teamMemberIds.filter(id=>id!==p.id):[...form!.teamMemberIds,p.id]})};}),
      teamHint:"已经跟别人的，点了就改到他这里",
      roles: (["member", "team", "leader", "admin"] as const).map((role) => ({
        label: role==="team"?"小组长":roleLabels[role],
        sel: role==="team"?!!form?.teamLead:!form?.teamLead&&form?.role===role,
        cls: (role==="team"?!!form?.teamLead:!form?.teamLead&&form?.role===role)?"on":"",
        pick: () => {if((role==="team"&&form?.teamLead)||(role===form?.role&&!form?.teamLead))return;setF({ role:role==="team"?"member":role,teamLead:role==="team",teamLeadId:null,teamMemberIds:[] });},
      })),
      roleHint:form?.teamLead?"自己照常交片发片，另外能看他带的人发了多少":form?.role==="admin"?"能看四个组、建号、改组、重置密码":form?.role==="leader"?"能看本组所有人、派人仿写":"只看自己的片子",
      hasErr: !!form?.err,
      err: form?.err,
      btn: working ? "正在保存" : form?.id ? "保存" : "建好，生成初始密码",
      save,
      pw: created?.initialPassword.replace(/^(...)(...)$/, "$1 $2"),
      phoneShow: created?.phone?.replace(/^(...)(....)(....)$/, "$1 $2 $3"),
      loginUrl: created?.loginUrl,
      groupRole: formGroup + " · " + (form?.teamLead?"小组长":roleLabels[form?.role || "member"]),
      doneTitle: "建好了：" + (created?.user.name || ""),
      doneSub: "把账号和初始密码发给他",
    },
    copyAccount,
    openSecurity: () => void openSecurity(),
    isReset: !!resetTarget,
    rs: {
      title: resetPw
        ? "重置好了"
        : "给 " + (resetTarget?.name || "") + " 重置密码？",
      sub: resetPw
        ? "把新密码发给 " + resetTarget?.name
        : "重置后他原来的密码就不能用了，用新的初始密码登录，进去再改",
      done: !!resetPw,
      pw: resetPw.replace(/^(...)(...)$/, "$1 $2"),
      phoneShow: resetCredential?.phone.replace(
        /^(...)(....)(....)$/,
        "$1 $2 $3",
      ),
      loginUrl: resetCredential?.loginUrl,
      note: resetPw ? "他登录后要改成自己的密码" : "他的视频号、片子都不受影响",
      btn: working ? "正在处理" : resetPw ? "复制新密码" : "重置",
      go: resetAction,
    },
    hasToast: !!toast,
    toast,
  };
  const logout = () =>
    void run(async () => {
      await api("/auth/logout", { method: "POST" });
      onLogout();
    });
  const importPeople = () =>
    void run(async () => {
      if (!importFile) {
        setExtraError("先选一个名单表格");
        return false;
      }
      try {
        const result = await api<{ created: Credential[] }>(
          "/admin/users/import",
          { method: "POST", file: importFile },
        );
        setImported(result.created);
        setExtraError("");
        await load();
      } catch (error) {
        const e = error as HttpError;
        setExtraError(
          e.data.errors
            ? e.data.errors
                .map(
                  (r: { row: number; message: string }) =>
                    `第 ${r.row} 行：${r.message}`,
                )
                .join("\n")
            : e.message,
        );
        return false;
      }
    });
  const showAudit = () =>
    void run(async () => {
      const result = await readAdminAudit();
      setLogs(result.logs);
      setExtra("audit");
    });
  return (
    <>
      {(onOverview||showingHot)&&<CompanyHeaderSummary><span>{dashboard.v.lampText}</span></CompanyHeaderSummary>}
      {perfView
        ? <AdminView v={{...v,perfPageId:'admin-perf',perfWaiting:!perfContentReady,
            experienceContent:<Experience onReady={()=>setPerfContentReady(true)}/>}}/>
        : externalView?<div className="g2-view-mount"><AdminView v={v}/></div>:<AdminView v={v}/>}
      {companyHeader&&onOverview&&<OverviewData user={user} dashboard={dashboard}/>}
      {externalHot&&(path===p.clone||path===p.cloneProducer?<CompanyCloneProgress admin settings={path===p.cloneProducer}/>:<CompanyHotWall admin dashboard={dashboard} bench={bench} isLibrary={path===p.benchmarks}/>)}
      {companyHeader&&peopleView&&<Roster people={v.people} query={q} onQuery={v.setQ} summary={v.pplCap}
        loaded={loaded} onAdd={v.openAdd} onImport={v.importList}
        groups={filters.map(f=>({...f,count:talentMatched.filter(person=>matchesGroupFilter(person,f.label)).length}))}/>}
      <div className={v.themeClass} style={{ minHeight: 0, paddingBottom: 0 }}>
        {dashboard.layer}<BenchmarkLayer ui={bench}/>
        {loadError && (
          <Sheet
            title="人员还没读出来"
            onClose={() => setLoadError("")}
            footer={
              <button className="bp sm" onClick={() => void load()}>
                重新读取
              </button>
            }
          >
            <p className="note">{loadError}</p>
          </Sheet>
        )}
        {extra === "me" && (
          <Sheet
            title="我的账号"
            sub={user.name + " · " + roleLabels[user.role]}
            onClose={closeAll}
            footer={
              <>
                <button className="link sm" onClick={showAudit}>
                  操作日志
                </button>
                <button className="bp sm" onClick={logout}>
                  退出登录
                </button>
              </>
            }
          >
            <AvatarEditor user={user} say={say}/>
            <p className="note">{user.phone}</p>
            <p className="note">人员与账号、四组总览、公司爆款和报表。</p>
          </Sheet>
        )}
        {extra === "import" && (
          <Sheet
            title={imported ? "名单导入好了" : "批量导入名单"}
            sub={
              imported
                ? "初始密码只显示这一次，请及时复制"
                : "一行一个人：名字、手机号、组、身份；可另加“视频号”列"
            }
            onClose={closeAll}
            footer={
              imported ? (
                <>
                  <span className="note">{imported.length} 个账号</span>
                  <button
                    className="bp sm"
                    disabled={working}
                    onClick={() =>
                      void run(async () => {
                        await copyText(
                          "网址：" +
                            imported[0].loginUrl +
                            "\n" +
                            imported
                              .map(
                                (c) =>
                                  `${c.user.name}\t${c.phone}\t${c.initialPassword}`,
                              )
                              .join("\n"),
                        );
                        setExtra(null);
                        setImported(null);
                        say("账号和密码复制好了");
                      })
                    }
                  >
                    复制这批账号和密码
                  </button>
                </>
              ) : (
                <>
                  <span className="note">
                    xlsx / csv / tsv，最多 500 人、1MB
                  </span>
                  <button
                    className="bp sm"
                    disabled={working}
                    onClick={importPeople}
                  >
                    {working ? "正在导入" : "导入，生成初始密码"}
                  </button>
                </>
              )
            }
          >
            {imported ? (
              <div className="credential-list">
                {imported.map((c) => (
                  <div className="pwbox" key={c.user.id}>
                    <span>
                      {c.user.name} · {c.phone}
                    </span>
                    <b>{c.initialPassword.replace(/^(...)(...)$/, "$1 $2")}</b>
                  </div>
                ))}
              </div>
            ) : (
              <>
                <input
                  className="file-input"
                  type="file"
                  accept=".xlsx,.csv,.tsv"
                  aria-label="名单表格"
                  onChange={(e) => {
                    setImportFile(e.target.files?.[0] || null);
                    setExtraError("");
                  }}
                />
                <p className="note">
                  组填写现有组名；身份填写组员、组长或管理员。手机号请设为文本格式。整批检查通过才会写入。
                </p>
                {extraError && (
                  <span className="err" role="alert">
                    {extraError}
                  </span>
                )}
              </>
            )}
          </Sheet>
        )}
        {extra === "security" && security && (
          <Sheet
            title={security.name + " · 状态与好麦登录"}
            sub="停用后所有登录立即失效；恢复后可以重新登录"
            onClose={closeAll}
            footer={<span className="note">每次操作都会记录到管理员日志</span>}
          >
            <div className="fld">
              账号状态
              <span className="mini" role="group" aria-label="账号状态">
                {(["active", "disabled"] as const).map((status) => (
                  <button
                    key={status}
                    className={security.status === status ? "on" : ""}
                    aria-pressed={security.status === status}
                    disabled={working}
                    onClick={() =>
                      void run(async () => {
                        try {
                          const result = await api<{ user: Person }>(
                            "/admin/users/" + security.id,
                            {
                              method: "PATCH",
                              body: {
                                name: security.name,
                                phone: security.phone,
                                groupId: security.groupId,
                                role: security.role,
                                status,
                                accounts: security.accounts,
                              },
                            },
                          );
                          setSecurity({
                            ...result.user,
                            phone: security.phone,
                          });
                          setExtraError("");
                          await load();
                          say(
                            status === "active" ? "账号恢复了" : "账号停用了",
                          );
                        } catch (error) {
                          setExtraError((error as Error).message);
                          return false;
                        }
                      })
                    }
                  >
                    {status === "active" ? "正常" : "停用"}
                  </button>
                ))}
              </span>
            </div>
            {extraError && (
              <span className="err" role="alert">
                {extraError}
              </span>
            )}
            <div className="fld">
              好麦登录
              {tokens.length ? (
                tokens.map((token) => (
                  <div className="kv" key={token.id}>
                    <div>
                      <span>
                        {token.deviceId} ·{" "}
                        {new Date(token.createdAt).toLocaleDateString("zh-CN", {
                          timeZone: "Asia/Shanghai",
                        })}
                      </span>
                      {token.revokedAt ? (
                        <b>已作废</b>
                      ) : (
                        <button
                          className="link sm"
                          disabled={working}
                          onClick={() =>
                            void run(async () => {
                              await api("/admin/tokens/" + token.id, {
                                method: "DELETE",
                              });
                              setTokens((list) =>
                                list.map((t) =>
                                  t.id === token.id
                                    ? { ...t, revokedAt: Date.now() }
                                    : t,
                                ),
                              );
                              say("这次好麦登录已作废");
                            })
                          }
                        >
                          作废登录
                        </button>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <span className="hint">还没有好麦登录</span>
              )}
            </div>
          </Sheet>
        )}
        {extra === "audit" && (
          <Sheet
            title="管理员操作日志"
            sub="最近 100 条，不记录密码和 token"
            onClose={closeAll}
          >
            <AdminAuditList logs={logs}/>
          </Sheet>
        )}
      </div>
    </>
  );
}
