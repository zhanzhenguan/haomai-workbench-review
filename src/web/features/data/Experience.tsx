import {CompanyPageHead} from '../../components/CompanyPageHead';
import {useCompanyHeader} from '../../hooks/company-header-context';
import {PollTimeoutNotice} from '../../utils/poll-timeout';
import { useEffect, useState } from 'react';
import { api } from '../../utils/api';
import {companyPaths} from '../../utils/company-navigation';
import {goPage} from '../../hooks/video-read';
import { configurePerf, perfReady } from '../../utils/perf';
import { PERF_LABELS } from '../../../shared/core/perf';
import { bridgeLabel } from '../../../shared/core/perf-labels';
import '../../styles/motion/experience.css';
import '../../styles/company/company-gemini-4.css';
import {hostPerfLabel} from '../../utils/host-perf';
const name = (s: string) => PERF_LABELS[s] || s;
const seconds = (ms: number) => ((ms || 0) / 1000).toFixed(1);
const date = (ms: number, timeOnly = false) => ms ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ...(timeOnly ? {} : { month: '2-digit', day: '2-digit' }), hour: '2-digit', minute: '2-digit', hour12: false }).format(ms) : '还没交上来';
const errorLabel: Record<string, string> = { 'api-5xx': '服务器出错', 'api-network': '连不上服务器', 'api-timeout': '等太久没回', 'bridge-fail': '好麦本体没办成', script: '页面出错', 'not-ready': '页面一直没出来' };
export const EXPERIENCE_FOOTNOTE = '“一般”是一半的次数比它快；“慢的时候”是最慢的那一成（十次里最慢的一次左右）。服务器算是服务器收到请求到算完的时间；路上传是数据在好麦和服务器之间来回的时间，网慢、数据大都会变长；本机是好麦在这台电脑上处理、画页面的时间。界面卡一下是点了以后画面停住超过 0.2 秒。明细和每天的汇总都留 30 天。选文件夹、扫码等要等人操作的只看出错；长任务单独看，不进最慢排行；普通请求、页面和操作超过 10 分钟不算时间。';
export function insightText(i: any) {
    if (!i) return '还没有记录，等同事用一会儿再看';
    const label = '「' + name(i.name || i.page) + '」';
    switch (i.template) {
        case 'not-ready': return '「' + name(i.page) + '」' + i.count + ' 次 15 秒没打开';
        case 'script': return '「' + name(i.page) + '」页面出错 ' + i.count + ' 次';
        case 'road': return label + '等主要等在路上';
        case 'server': return label + '服务器算得慢';
        case 'local': return label + '卡在本机';
        case 'mixed': return label + '大家一共等得最多';
        default: return '还没有记录，等同事用一会儿再看';
    }
}
function Table({ heads, children }: { heads: string[]; children: React.ReactNode }) {
    return <div className="xp-scroll-shell"><div className="xp-scroll" tabIndex={0} role="region" aria-label={heads.join('、') + '，可左右滚动'}><table><thead><tr>{heads.map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div><small className="xp-scroll-hint" aria-hidden="true">左右滑动查看 →</small></div>;
}
function WeekChart({ days }: { days: any[] }) {
    const [tip, setTip] = useState<number | null>(null), [showTable, setShowTable] = useState(false);
    const highest = days.reduce((best, d, i) => d.p90 > days[best].p90 ? i : best, 0);
    const target = Math.max(1, days[highest]?.p90 / 1000 || 1) / 3;
    const power = 10 ** Math.floor(Math.log10(target));
    const step = ([1, 2, 4, 5, 10].find(n => n * power >= target) || 10) * power, top = step * 3 * 1000;
    const description = (d: any) => `${date(d.day).split(' ')[0]} · 慢的时候 ${seconds(d.p90)} 秒 · ${d.count.toLocaleString()} 次 · ${d.versions.join('、') || '没有新版本'}`;
    return <section className="xp-card xp-pane xp-trend"><h2>近 7 天：打开页面“慢的时候”要几秒</h2><p>柱子下面写的是那天第一次出现的新版本，看新版本有没有变快</p>
        <div className="xp-chart-area" role="group" aria-label="近 7 天打开页面慢的时候的秒数">
            {[0, 1, 2, 3].map(i => <div className="xp-gridline" key={i} style={{ bottom: i / 3 * 100 + '%' }}><span>{Number((i * step).toFixed(2))} 秒</span></div>)}
            {days.map((d, i) => <button className="xp-column" key={d.day} data-perf="perf-table" aria-label={description(d)} title={description(d)} onPointerEnter={() => setTip(i)} onPointerLeave={() => setTip(null)} onFocus={() => setTip(i)} onBlur={() => setTip(null)}>
                <span className="xp-bar" style={{ height: Math.max(0, d.p90 / top * 100) + '%' }} />
                {(i === highest || i === days.length - 1) && d.count > 0 && <span className="xp-bar-value" style={{ bottom: d.p90 / top * 100 + '%' }}>{seconds(d.p90)}</span>}
            </button>)}
            {tip !== null && <div className="xp-chart-tip" role="tooltip">{description(days[tip])}</div>}
        </div>
        <div className="xp-xlabels">{days.map(d => <div key={d.day}><span>{new Date(d.day + 8 * 3600000).toISOString().slice(5, 10)}</span><small className="xp-version">{d.versions.map((v: string) => <span key={v}>{v.startsWith('换了 ') ? <>换了 <wbr /><b>{v.slice(3)}</b></> : v}</span>)}</small></div>)}</div>
        <button className="xp-link" data-perf="perf-table" aria-expanded={showTable} onClick={() => setShowTable(!showTable)}>{showTable ? '收起表格' : '看表格'}</button>
        {showTable && <Table heads={['日期', '慢的时候', '次数', '新版本']}>{days.map(d => <tr key={d.day}><td>{date(d.day).split(' ')[0]}</td><td>{seconds(d.p90)} 秒</td><td>{d.count}</td><td>{d.versions.join('、') || '—'}</td></tr>)}</Table>}
    </section>;
}
function Computers({ devices }: { devices: any[] }) {
    const [all, setAll] = useState(false);
    const flagged = devices.filter(d => d.slow || d.old), normal = devices.filter(d => !d.slow && !d.old);
    const visible = [...flagged, ...(all ? normal : normal.slice(0, 5))];
    return <section className="xp-card xp-pane xp-computers"><h2>按电脑</h2><p>谁的电脑明显比别人慢，一眼找出来</p>
        <Table heads={['谁的电脑', '打开页面慢的时候', '网络延迟', '版本']}>{visible.map(d => <tr className={d.slow || d.old ? 'xp-flagged' : ''} key={d.userId + d.deviceId}><td>{d.computerName}{d.slow && <span className="xp-flag">比大家慢 {d.ratio.toFixed(1)} 倍</span>}{d.old && <span className="xp-flag">版本还旧</span>}</td><td>{seconds(d.p90)} 秒</td><td>{d.rtt === null ? '没取到' : d.rtt + ' ms'}</td><td>{d.clientVersion}</td></tr>)}
            {normal.length > 5 && <tr><td colSpan={4}><button className="xp-link" data-perf="perf-table" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '收起正常电脑' : `其他 ${normal.length - 5} 台 正常`}</button></td></tr>}
        </Table>
    </section>;
}
export function Experience({ onReady }: { onReady: () => void }) {
    const companyHeader=useCompanyHeader();
    const [range, setRange] = useState('today'), [data, setData] = useState<any>(), [error, setError] = useState('');
    const load = () => {
        let active = true; setError('');
        void api('/admin/perf?range=' + range).then(d => { if (active) { setData(d); onReady(); perfReady('admin-perf'); } }, () => { if (active) setError('体验记录还没读出来，再试一次'); });
        return () => { active = false; };
    };
    useEffect(load, [range]);
    const controls=<div><div className="xp-range" role="group" aria-label="体验时间">{[['today', '今天'], ['week', '近 7 天']].map(([id, label]) => <button key={id} data-perf="perf-range" aria-pressed={range === id} onClick={() => setRange(id)}>{label}</button>)}</div><p className="xp-meta">{data ? `${data.devicesInUse} 台电脑在用 · 最后一次交上来 ${date(data.last, true)}` : '正在读记录…'}</p></div>;
    return <div className={'experience'+(companyHeader?' g4 g4-experience':'')} aria-label="体验记录">
        {companyHeader
            ? <CompanyPageHead title="体验" section="资产与系统" description={<h2 className="xp-description">同事在哪里等</h2>}>{controls}</CompanyPageHead>
            : <div className="xp-heading"><div><span className="tagline">体验 · 只有管理员能看</span><h1>同事在哪里等</h1><p>先量清楚，再把最耽误事的地方修好。</p></div>{controls}</div>}
        {companyHeader&&<section className="panel g4-experience-settings">
            <div className="panel-head"><h2>动效体验与运维告警</h2></div>
            <div className="panel-body"><ExperienceSettings/></div>
        </section>}
        {error && <p role="status">{error} <button data-perf="read-retry" onClick={load}>重新读取</button></p>}
        {data && <><div className="xp-kpis">{[['打开页面', data.page, '切到一个页面，到内容出来'], ['点了等结果', data.action, '从点下去，到结果画出来']].map(([label, stats, foot]: any) => <section className="xp-card xp-kpi" key={label}><span>{label}</span><div className="xp-value"><small>一般</small><b>{seconds(stats.p50)}</b><small>秒</small></div><p>慢的时候 <strong>{seconds(stats.p90)}</strong> 秒 · {stats.count.toLocaleString()} 次</p><small>{foot}</small></section>)}<section className="xp-card xp-kpi"><span>界面卡一下</span><div className="xp-value"><b>{data.jank.count}</b><small>次</small></div><p>最长 {seconds(data.jank.max)} 秒</p><small>画面停住超过 0.2 秒</small></section><section className="xp-card xp-kpi xp-insight"><span>一句话</span><strong>{insightText(data.insight)}</strong><small>先看出错，再看大家等得最多的一项</small></section></div>
            <section><div className="xp-section-head"><h2>最该先修的</h2><div className="xp-legend"><span className="server">服务器算</span><span className="road">路上传</span><span className="local">本机（好麦）</span></div></div><div className="xp-card"><Table heads={['哪里', '一般', '慢的时候', '大家一共等了', '等的时间花在哪']}>{data.top.map((r: any, i: number) => { const split = [r.server, r.road, r.local].map(n => r.total ? Math.round(n / r.total * 100) : 0); return <tr key={i}><td><b>{i + 1}　{name(r.name)}</b><small>{r.kind === 'page' ? '打开页面' : '点了等结果'} · {r.count} 次</small></td><td>{seconds(r.p50)} 秒</td><td className="xp-slow">{seconds(r.p90)} 秒</td><td>{Math.round(r.total / 60000)} 分钟</td><td><div className="xp-stack" tabIndex={0} aria-label={`服务器算 ${split[0]}%，路上传 ${split[1]}%，本机 ${split[2]}%`}>{split.map((p, j) => <span key={j} className={['server', 'road', 'local'][j]} style={{ width: p + '%' }} />)}</div><small>服务器 {split[0]}% · 路上 {split[1]}% · 本机 {split[2]}%</small></td></tr>; })}</Table>{!data.top.length && <p className="xp-empty">还没有等待记录</p>}</div></section>
            <section className="xp-errors"><h2>出错最多的</h2><div className="xp-card">{data.errors.length ? <Table heads={['哪里', '什么错', '次数', '几台电脑', '最近一次']}>{data.errors.map((r: any, i: number) => <tr key={i}><td>{name(r.page)}{name(r.name) !== name(r.page) && <small>{r.status === 'bridge-fail' ? bridgeLabel(r.name) : name(r.name)}</small>}{r.file && <small>{r.file}:{r.line}</small>}</td><td><span className={'xp-error-tag xp-error-' + r.status}>{errorLabel[r.status]}</span></td><td>{r.count}</td><td>{r.devices}</td><td>{date(r.last, true)}</td></tr>)}</Table> : <p className="xp-empty">今天没出错</p>}</div></section>
            <section className="xp-bridges"><h2>好麦本体干活</h2><div className="xp-card"><Table heads={['做什么', '次数', '一般', '慢的时候', '最慢一次']}>{[...data.bridges,...(data.longBridges?.length?[{heading:true},...data.longBridges]:[])].map((r: any) => r.heading?<tr className="xp-bridge-group" key="long"><td colSpan={5}>要跑很久的</td></tr>:<tr key={r.name}><td>{bridgeLabel(r.name)}</td><td>{r.count}</td><td>{seconds(r.p50)} 秒</td><td>{seconds(r.p90)} 秒</td><td>{seconds(r.max)} 秒</td></tr>)}</Table>{!data.bridges.length && !data.longBridges?.length && <p className="xp-empty">还没有本体干活的记录</p>}<p className="xp-wait-note">选文件夹、扫码登录这类要等人操作的不算时间，共 {data.waitingCount||0} 次，只看出错</p></div></section>
            <section aria-label="主进程卡顿"><h2>主进程卡顿</h2><div className="xp-card"><Table heads={['占住主进程的操作','卡了几次','最长一次','几台电脑']}>{(data.stalls||[]).map((r:any)=><tr key={r.name}><td>{hostPerfLabel(r.name)}</td><td>{r.count}</td><td>{seconds(r.max)} 秒</td><td>{r.devices}</td></tr>)}</Table>{!data.stalls?.length&&<p className="xp-empty">还没有超过 0.2 秒的主进程卡顿记录</p>}<p className="xp-wait-note">只统计同步占住主进程的时间；等磁盘或网络另看“好麦本体干活”。一次卡顿可能涉及多个操作，所以各行次数不能相加。</p></div></section>
            <section aria-label="宿主计时"><h2>宿主计时</h2><div className="xp-card"><Table heads={['做什么','次数','一般','最慢一次']}>{(data.hosts||[]).map((r:any)=><tr key={r.name}><td>{hostPerfLabel(r.name)}</td><td>{r.count}</td><td>{seconds(r.p50)} 秒</td><td>{seconds(r.max)} 秒</td></tr>)}</Table>{!data.hosts?.length&&<p className="xp-empty">还没有宿主计时记录</p>}</div></section>
            <div className="xp-grid-two"><WeekChart days={data.days} /><Computers devices={data.devices} /></div>
            <section><h2>慢的明细</h2><div className="xp-card"><Table heads={['时间', '哪里', '等了多久', '服务器 / 路上 / 本机']}>{data.details.map((d: any, i: number) => <tr key={i}><td>{date(d.at)}</td><td>{name(d.name)}{name(d.name) !== name(d.page) && <small>{name(d.page)}</small>}</td><td>{seconds(d.ms)} 秒</td><td>{seconds(d.server)} / {seconds(d.road)} / {seconds(d.local)} 秒</td></tr>)}</Table>{!data.details.length && <p className="xp-empty">还没有超过 5 秒的明细</p>}</div></section><footer className="xp-foot"><b>怎么看：</b>{EXPERIENCE_FOOTNOTE}</footer>
        </>}
    </div>;
}

function useBackup() {
    const [data,setData]=useState<any>(),[slow,setSlow]=useState(false);
    useEffect(()=>{
        let live=true;const notice=new PollTimeoutNotice();
        const read=(background=false)=>void api('/admin/backup-status',{timeoutMs:background?20000:undefined}).then(d=>{
            if(live){notice.success();setSlow(false);setData(d);}
        },e=>{
            if(!live)return;
            if(background&&notice.failure(e,()=>setSlow(true)))return;
            setSlow(false);setData({state:'missing'});
        });
        // 11-09: no polling while 好麦 is minimized or hidden; one read when it comes back.
        const poll=()=>{if(!document.hidden)read(true);};
        read();const timer=setInterval(poll,60000);document.addEventListener('visibilitychange',poll);
        return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',poll);};
    },[]);
    return data?{...data,slow}:slow?{state:'missing',slow}:undefined;
}
export function BackupAlert({ openSettings }: {
    openSettings: () => void;
}) {
    const company=useCompanyHeader(),d=useBackup();
    return d&&['error','stale'].includes(d.state)?<p className="backup-alert" role="status">
        <button data-perf="nav-settings" onClick={company?()=>goPage(companyPaths.experience):openSettings}>数据异地备份有问题，去设置看看</button>
    </p>:null;
}
export function ExperienceSettings() {
    const [enabled, setEnabled] = useState<boolean>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const backup = useBackup();
    useEffect(() => { void api('/admin/perf-settings').then(d => setEnabled(d.enabled), () => setError('开关还没读出来')); }, []);
    const toggle = async () => { if (enabled === undefined || busy)
        return; setBusy(true); setError(''); try {
        const d = await api('/admin/perf-settings', { method: 'PUT', body: { enabled: !enabled } });
        setEnabled(d.enabled);
        configurePerf({ enabled: d.enabled });
    }
    catch {
        setError('没存上，再试一次');
    }
    finally {
        setBusy(false);
    } };
    return <><section className="setc" aria-label="记体验"><div className="setc-h"><b>记体验</b></div><div className="srow"><span>记体验</span><div className="sval"><button className="bs sm" data-perf="perf-toggle" role="switch" aria-checked={!!enabled} disabled={busy || enabled === undefined} onClick={() => void toggle()}>{enabled === undefined ? '正在读取' : enabled ? '已开启' : '已关闭'}</button><small>记录同事在哪里等、等了多久，帮助改进好麦。</small>{error && <small role="status">{error}</small>}</div></div></section>
  <section className="setc" aria-label="数据备份"><div className="setc-h"><b>数据备份</b></div><div className="srow"><div className="sval backup-copy">{!backup ? '正在读备份记录…' : backup.state === 'missing' ? '还没有备份记录' : <><span className={['error', 'stale'].includes(backup.state) ? 'backup-bad' : ''}>{backup.state === 'ok' ? `最近一次异地备份：${new Date(backup.finishedAt + 8 * 3600000).toISOString().slice(0, 10) === new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) ? '今天 ' + date(backup.finishedAt, true) : date(backup.finishedAt)} ✓` : backup.state === 'stale' ? `已经 ${backup.days} 天没备份了` : `${date(backup.at)} 没备上：${backup.reason}`}</span>{backup.state === 'error' && backup.previousSuccessAt && <small>前一次成功是 {date(backup.previousSuccessAt)}</small>}{backup.state === 'ok' && <small>数据库 {backup.gzBytes === null ? '—' : (backup.gzBytes / 1048576).toFixed(1)} MB · 图片 {backup.mediaTotal ?? '—'} 个 · 存储桶里留着 {backup.keptSets ?? '—'} 份，30 天自动删</small>}</>}{backup?.slow&&<small>网有点慢，正在重试</small>}</div></div></section></>;
}
