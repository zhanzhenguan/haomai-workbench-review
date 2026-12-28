import {useEffect, useState} from 'react';
import type {talentRanking, VideoData} from '../../../server/modules/video/video-data';
import type {CurrentUser} from '../../../shared/schema';
import {compareVideoPlays} from '../../../shared/video-data-ranking';
import {UnassignedTalents, useAccountTalents} from '../talent/AccountTalent';
import {api, copyText} from '../../utils/api';
import {Avatar} from '../../components/Avatar';
import {DataWatch, requestVideoPreview} from '../data/DataWatch';
import {CoverImage} from '../../components/CoverImage';
import {videoNumber as num} from '../../hooks/video-read';
import '../../styles/company/company-gemini-3.css';

type Ranking=ReturnType<typeof talentRanking>;
type Talent=Ranking['talents'][number];
type Film=VideoData['films'][number];
const periods=[['day','昨天'],['week','近 7 天'],['month','本月']] as const;
type Period=typeof periods[number][0];
type Stats=Pick<Talent,'yesterdayPlays'|'coverage'|'week'|'month'>;
const value=(row:Stats,period:Period)=>period==='day'?row.yesterdayPlays:row[period].coverage.hasValues?row[period].plays:null;
const coverage=(row:Stats,period:Period)=>period==='day'?row.coverage:row[period].coverage;
const signed=(delta:number)=>`${delta>=0?'+':''}${num(delta)}`;

export function CompanyTalentBoard({theme,user,refreshKey,onNumbers,onCount,data}:{theme:string;user:CurrentUser;refreshKey:number;onNumbers:(film:Film)=>void;onCount:(count:number)=>void;data:VideoData}) {
  const [ranking,setRanking]=useState<Ranking>();
  const [error,setError]=useState(''),[retry,setRetry]=useState(0),[toast,setToast]=useState('');
  const [period,setPeriod]=useState<Period>('day');
  const [talentId,setTalent]=useState(''),[accountId,setAccount]=useState('');
  const [detail,setDetail]=useState<VideoData>(),[busy,setBusy]=useState(false),[watch,setWatch]=useState<Film>();
  const accountTalents=useAccountTalents(user,refreshKey);

  useEffect(()=>{
    let live=true;
    setError('');
    void api<Ranking>('/video-data/talents').then(response=>{
      if(live){setRanking(response);onCount(response.talents.length);}
    }).catch(e=>{if(live)setError(e.message);});
    return()=>{live=false;};
  },[refreshKey,retry,onCount]);
  useEffect(()=>{
    if(!talentId)return;
    let live=true;
    setBusy(true);setError('');
    void api<VideoData>('/video-data?talent='+encodeURIComponent(talentId)).then(response=>{
      if(!live)return;
      setDetail(response);
      setAccount(id=>response.accounts.some(account=>account.id===id)?id:'');
    }).catch(e=>{if(live){setDetail(undefined);setAccount('');setError(e.message);}}).finally(()=>{if(live)setBusy(false);});
    return()=>{live=false;};
  },[talentId,refreshKey,retry]);

  const talents=[...ranking?.talents??[]].sort((a,b)=>compareVideoPlays(value(a,period),value(b,period))||a.id.localeCompare(b.id));
  const ranked=talents.filter(t=>{const c=coverage(t,period);return c.expected>0&&c.read===c.expected&&c.hasValues;});
  const ranks=new Map(ranked.map((t,i)=>[t.id,i+1]));
  const comparable=ranked.filter(t=>t.comparable);
  const previous=[...comparable].sort((a,b)=>compareVideoPlays(a.previousPlays,b.previousPlays)||a.id.localeCompare(b.id));
  const groupNames=new Map<string, Set<string>>();
  for(const account of accountTalents.accounts){
    if(!account.talentId||!account.groupName)continue;
    const names=groupNames.get(account.talentId)??new Set<string>();
    names.add(account.groupName);groupNames.set(account.talentId,names);
  }
  const group=(t:Talent)=>[...groupNames.get(t.id)??[]].join('、');
  const showDelta=period==='day'&&talents.some(t=>t.comparable);
  const change=(t:Talent)=>{
    const c=coverage(t,period);
    if(c.read<c.expected)return `${c.read}/${c.expected} 已读 · 读齐后参与排名`;
    if(!t.comparable||t.yesterdayPlays===null||t.previousPlays===null)return '前天数据没拿全';
    const delta=t.yesterdayPlays-t.previousPlays;
    const place=previous.indexOf(t)-comparable.indexOf(t);
    return `${signed(delta)} · ${place===0?'持平':place>0?`升 ${place} 名`:`降 ${-place} 名`}`;
  };
  const showBest=talents.some(t=>t.best?.filmId);
  const account=detail?.accounts.find(a=>a.id===accountId);
  const selected=talents.find(t=>t.id===talentId);
  const films=detail?.films.filter(f=>f.accountId===accountId).sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||a.id.localeCompare(b.id))??[];
  const openTalent=(id:string)=>{setDetail(undefined);setAccount('');setTalent(id);};
  const copy=async(film:Film)=>{
    try{
      const url=film.shareUrl||(await requestVideoPreview(film)).shareUrl;
      if(!url){setToast('分享链接下次拿数据时带回来');return;}
      await copyText(url);setToast('链接已复制');
    }catch(e){setToast((e as Error).message);}
  };
  const openBest=async(t:Talent)=>{
    try{
      const response=await api<VideoData>('/video-data?talent='+encodeURIComponent(t.id));
      const film=response.films.find(f=>f.id===t.best?.filmId)||response.films.find(f=>!!t.best?.externalId&&f.externalId===t.best.externalId);
      if(film)setWatch(film);else {openTalent(t.id);setToast('这条片子已更新，先看这位达人的号');}
    }catch(e){setToast((e as Error).message);}
  };
  const identity=(t:Talent)=><span className="g3-identity"><Avatar user={t} imageUrl={t.avatarUrl??undefined} avatarCropped={t.avatarCropped} size={36}/><span><b>{t.name}</b>{group(t)&&<small>{group(t)}</small>}</span></span>;

  return <section className="g3 g3-talent-board" aria-label="达人榜" aria-busy={!!talentId&&busy}>
    <div className="g3-toolbar">
      {talentId?<><button className="g3-button" onClick={()=>openTalent('')}>‹ 达人榜</button>{account&&<button className="g3-button" onClick={()=>setAccount('')}>‹ {selected?.name}的号</button>}</>:<div className="seg" role="group" aria-label="达人榜周期">{periods.map(([id,label])=><button key={id} aria-pressed={period===id} onClick={()=>setPeriod(id)}>{label}</button>)}</div>}
    </div>
    {error&&<p className="notice-banner" role="alert">{error} <button className="g3-button" onClick={()=>setRetry(n=>n+1)}>再试一次</button></p>}
    {(!ranking||talentId&&busy)&&!error&&<p role="status">正在拿数据</p>}
    {ranking&&!talentId&&<>
      {ranked.length>0&&<div className="kpi-grid g3-talent-kpis">{ranked.slice(0,3).map((t,i)=><article className={'kpi-card'+(i===0?' accent':'')} key={t.id}>
        <small>{['第一名','第二名','第三名'][i]} · {periods.find(([key])=>key===period)?.[1]}</small>
        <button className="g3-text-button" onClick={()=>openTalent(t.id)}>{identity(t)}</button>
        <b>{num(value(t,period))} <small>播放</small></b><small>{t.accountCount} 个号 · {t.riseCount} 条起量{showDelta&&' · 比前天 '+change(t)}</small>
        {t.best?.filmId&&<button className="g3-text-button" onClick={()=>void openBest(t)}>带量的那条 · {t.best.film}</button>}
      </article>)}</div>}
      <section className="panel"><div className="panel-head"><h2>达人排行</h2><small>{talents.length} 位达人</small></div>
        <div className="table-wrap"><table className="data-table"><thead><tr><th>名次</th><th>达人</th><th>号数</th><th>播放</th><th>起量</th>{showDelta&&<th>比前天</th>}{showBest&&<th>带量的那条</th>}</tr></thead><tbody>
          {[...ranked.slice(3),...talents.filter(t=>!ranks.has(t.id))].map(t=><tr key={t.id}><td>{ranks.get(t.id)??'—'}</td><td><button className="g3-text-button" onClick={()=>openTalent(t.id)}>{identity(t)}</button></td><td>{t.accountCount}</td><td>{num(value(t,period))}{!ranks.has(t.id)&&<small>读齐后参与排名</small>}</td><td>{t.riseCount}</td>{showDelta&&<td>{change(t)}</td>}{showBest&&<td>{t.best?.filmId?<button className="g3-text-button" onClick={()=>void openBest(t)}>{t.best.film}</button>:'—'}</td>}</tr>)}
        </tbody></table></div>{!talents.length&&<p className="g3-empty">还没有配好达人的号</p>}
      </section>
      <div className="g3-talent-unassigned"><UnassignedTalents model={accountTalents} theme={theme} onSaved={()=>setRetry(n=>n+1)} accountStats={data.accounts}/></div>
    </>}
    {talentId&&detail&&!account&&<section className="panel"><div className="panel-head"><h2>{selected?.name}的号</h2><small>{detail.accounts.length} 个号</small></div><div className="table-wrap"><table className="data-table"><thead><tr><th>号名</th><th>运营</th><th>播放</th><th>片子</th></tr></thead><tbody>
      {[...detail.accounts].sort((a,b)=>compareVideoPlays(value(a,period),value(b,period))||a.id.localeCompare(b.id)).map(a=><tr key={a.id}><td><button className="g3-text-button" onClick={()=>setAccount(a.id)}>{a.name}</button></td><td>{a.person}</td><td>{num(value(a,period))}</td><td>{detail.films.filter(f=>f.accountId===a.id).length}</td></tr>)}
    </tbody></table></div></section>}
    {talentId&&account&&<section className="panel"><div className="panel-head"><h2>{account.name}的片子</h2><small>{films.length} 条</small></div><div className="table-wrap"><table className="data-table"><thead><tr><th>作品</th><th>昨天新增播放</th><th>总播放</th><th>点赞 / 转发</th><th>操作</th></tr></thead><tbody>
      {films.map(film=><tr key={film.id}><td><div className="g3-work">{film.coverUrl&&<CoverImage className="g3-work-cover" src={film.coverUrl} alt="" loading="lazy"/>}<b>{film.product||film.title}</b></div></td><td>{num(film.yesterdayPlays)}</td><td>{num(film.plays)}</td><td>{num(film.likes)} / {num(film.shares)}</td><td><div className="g3-toolbar"><button className="g3-button" onClick={()=>setWatch(film)}>看片</button><button className="g3-button" onClick={()=>void copy(film)}>复制链接</button></div></td></tr>)}
    </tbody></table></div>{!films.length&&<p className="g3-empty">这个号还没有片子</p>}</section>}
    {toast&&<p role="status" className="notice-banner">{toast} <button className="g3-button" aria-label="关闭提示" onClick={()=>setToast('')}>×</button></p>}
    {watch&&<DataWatch key={watch.id} film={watch} onClose={()=>setWatch(undefined)} onNumbers={()=>{onNumbers(watch);setWatch(undefined);}} onMissing={()=>{}}/>}
  </section>;
}
