import * as Dialog from '@radix-ui/react-dialog';
import type {ReactNode} from 'react';
import type {VideoData} from '../../../server/modules/video/video-data';
import {AdWatchNumbers} from '../talent/AdLedger';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {CoverImage} from '../../components/CoverImage';
import {videoNumber as number, videoTime} from '../../hooks/video-read';
import '../../styles/company/company-gemini-3.css';

type Film = VideoData['films'][number];
type Choice = {label:string; sel:boolean; pick:()=>void};
export type CompanyVideoBoardValues = {
  yesterday?:string; comparison?:string; comparisonNumber?:string; heroLabel?:string; riseCount?:string; secondValue?:string; total30?:string;
  todos?:{title:string; sub:string; hasAction:boolean; action:string; go:()=>void; buttonCls?:string}[]; selectionTodo?:ReactNode;
  groups?:{id:string; name:string; plays:string; accountCount:number; readCount:number; open:()=>void}[];
  people?:{id:string; name:string; plays:string; riseCount:number; works:number; freshness:string; open:()=>void}[];
  accounts?:{id:string; name:string; note:string; yesterday:string; weekPlays:string; fans:string; freshness:string; picked?:boolean; open:()=>void}[];
  periods?:Choice[]; groupModes?:Choice[]; filters?:Choice[]; hasBack:boolean; back:()=>void; backLabel:string;
};
const date = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

function Segments({label,options}: {label:string; options?:Choice[]}) {
  return options?.length ? <div className="seg" role="group" aria-label={label}>{options.map(option=><button key={option.label} aria-pressed={option.sel} onClick={option.pick}>{option.label}</button>)}</div> : null;
}

function Panel({title, extra, children}: {title:string; extra?:ReactNode; children:ReactNode}) {
  return <section className="panel"><div className="panel-head"><h2>{title}</h2>{extra}</div>{children}</section>;
}

function Cover({film}: {film:Film}) {
  return film.coverUrl?<CoverImage className="g3-work-cover" src={film.coverUrl} alt="" loading="lazy"/>:<span className="g3-work-cover" aria-hidden="true"/>;
}

function Review({film, close, watch, assign}: {film:Film; close:()=>void; watch:()=>void; assign?:()=>void}) {
  const extra=film.extra;
  const percent=(value:unknown)=>typeof value==='number'?Math.round(value*100)+'%':'—';
  const metric=(value:unknown)=>typeof value==='number'?number(value):'—';
  const high=Math.max(1,...film.history.map(day=>day.plays??0));
  const stats=[['点赞',number(film.likes)],['收藏',metric(extra.favorites)],['评论',number(film.comments)],
    ['转发',number(film.shares)],['聊天转发',metric(extra.sharesChat)],['朋友圈转发',metric(extra.sharesSns)],
    ['看完率',percent(extra.fullPlayRate)],['平均看',typeof extra.avgPlayTimeSec==='number'?extra.avgPlayTimeSec+' 秒':'—'],
    ['不到 3 秒就划走',percent(extra.fastFlipRate)],['带来关注',metric(extra.follows)],
    ['挂的商品',extra.product?.title||'没挂'],['发布时间',date.format(film.publishedAt)]];
  return <Dialog.Root open onOpenChange={open=>{if(!open)close();}}>
    <Dialog.Overlay className="g3-overlay"/>
    <Dialog.Content className="g3-modal" aria-describedby={undefined}>
      <div className="panel-head"><Dialog.Title>作品复盘</Dialog.Title><Dialog.Close className="g3-button" aria-label="关闭">×</Dialog.Close></div>
      <div className="g3-review-intro"><Cover film={film}/><div><b>{film.title}</b><small>{[film.account,film.product,film.tag].filter(Boolean).join(' · ')}</small></div><button className="g3-button" onClick={watch}>看片</button></div>
      <div className="kpi-grid g3-review-kpis"><div><small>总播放</small><b>{number(film.plays)}</b></div><div><small>昨天涨了</small><b>{number(film.yesterdayPlays)}</b></div>{film.duration!=null&&<div><small>片子时长</small><b>{film.duration} 秒</b></div>}</div>
      <dl className="g3-review-metrics">{stats.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {film.noCopyMessage&&<p className="g3-review-note">{film.noCopyMessage}</p>}
      <div className="g3-trend"><b>近 7 天每天涨多少</b>{film.history.length>0&&<><svg viewBox="0 0 396 56" preserveAspectRatio="none" aria-label="近7天播放走势"><polyline points={film.history.map((day,i)=>`${i*66},${50-(day.plays??0)/high*44}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2"/></svg><div>{film.history.map(day=><span key={day.date} title={day.date}>{number(day.plays)}</span>)}</div></>}</div>
      {(film.ad||film.adToday)&&<AdWatchNumbers film={film}/>}
      <div className="g3-modal-foot"><small>数据 {videoTime(film.capturedAt)} 拿的</small>{assign&&<button className="g3-button" onClick={assign}>派人仿写</button>}</div>
    </Dialog.Content>
  </Dialog.Root>;
}

type Props = {data?:VideoData; v:CompanyVideoBoardValues; table:Film[]; companyTop:boolean; error:string; title:string; filterAccount:string;
  review?:Film; onRetry:()=>void; onAccount:(id:string)=>void; onReview:(film?:Film)=>void; onWatch:(film:Film,event?:React.MouseEvent<HTMLElement>)=>void;
  onAssign:(film:Film)=>void; canAssign:boolean; children?:ReactNode};

export function CompanyVideos({data,v,table,companyTop,error,title,filterAccount,review,onRetry,onAccount,onReview,onWatch,onAssign,canAssign,children}:Props) {
  const cards=[['昨天新增播放',v.yesterday],['起量的片子',v.riseCount],['今天拿到数据的号',v.secondValue],['近 30 天总播放',v.total30]];
  const hits=data?.films.filter(f=>f.label==='up')??[];
  return <main className="company-nav-width g3 g3-videos">
    <CompanyPageHead title="视频数据与复盘" section="账号监控" description={v.heroLabel}/>
    {v.hasBack&&<button className="g3-button" onClick={v.back}>{v.backLabel}</button>}
    {error&&<div role="alert" className="notice-banner">{error} <button className="g3-button" onClick={onRetry}>再试一次</button></div>}
    {!data&&!error&&<p role="status">正在拿数据</p>}
    {data&&<>
      <div className="kpi-grid">{cards.map(([label,value],i)=><article key={label} className={'kpi-card'+(i===0?' accent':'')}><small>{label}</small><b>{value}</b>{i===0&&<small>{v.comparison}{v.comparisonNumber}</small>}</article>)}</div>
      <Panel title="要看的">
        {v.todos?.map((todo,index)=><div key={index} className="g3-todo"><div><b>{todo.title}</b><small>{todo.sub}</small></div>{todo.hasAction&&<button className={'g3-button '+(todo.buttonCls??'')} onClick={todo.go}>{todo.action}</button>}</div>)}
        {v.selectionTodo}{!v.todos?.length&&<p className="g3-empty">暂无待办</p>}
      </Panel>
      {companyTop&&<Panel title="四组对比" extra={<Segments label="跑量周期" options={v.periods}/>}>
        <div className="g3-link-grid">{v.groups?.map(group=><button className="g3-button" key={group.id} aria-label={'看'+group.name+'的数据'} onClick={group.open}><b>{group.name}</b><span>新增播放 {group.plays}</span><small>{group.readCount}/{group.accountCount} 个号已读</small></button>)}</div>
      </Panel>}
      <Panel title="起量的片子" extra={<small>{hits.length} 条</small>}>
        <div className="g3-link-grid">{hits.map(film=><div className="g3-hit" key={film.id}><Cover film={film}/><div><button className="g3-text-button" onClick={()=>onReview(film)}>{film.title}</button><small>{[film.person,film.product,film.account].filter(Boolean).join(' · ')} · 新增播放 {number(film.yesterdayPlays)}</small>{canAssign&&film.canRewrite&&<button className="g3-text-button desktop-assign" onClick={()=>onAssign(film)}>派人仿写</button>}</div></div>)}</div>
        {!hits.length&&<p className="g3-empty">暂无起量片子</p>}
      </Panel>
      <Panel title="组员跑量" extra={<div className="g3-toolbar"><Segments label="跑量排法" options={v.groupModes?.length===2?v.groupModes:undefined}/>{!companyTop&&<Segments label="跑量周期" options={v.periods}/>}</div>}>
        <div className="table-wrap"><table className="data-table"><thead><tr><th>组员</th><th>新增播放</th><th>起量</th><th>发了</th><th>数据什么时候拿的</th></tr></thead><tbody>
          {v.people?.map(person=><tr key={person.id} data-person={person.id}><td>{person.id.startsWith('team:')?<b>{person.name}</b>:<button className="g3-text-button" aria-label={'看'+person.name+'的片子'} onClick={person.open}>{person.name}</button>}</td><td>{person.plays}</td><td>{person.riseCount}</td><td data-l="发了">{person.works}</td><td>{person.freshness}</td></tr>)}
        </tbody></table></div>
      </Panel>
      <Panel title="视频号"><div className="table-wrap"><table className="data-table"><thead><tr><th>视频号</th><th>昨天新增播放</th><th>近 7 天播放</th><th>粉丝</th><th>读数</th></tr></thead><tbody>
        {v.accounts?.map(account=><tr key={account.id}><td><button className="g3-text-button" aria-pressed={account.picked} onClick={account.open}>{account.name}</button><small>{account.note}</small></td><td>{account.yesterday}</td><td>{account.weekPlays}</td><td>{account.fans}</td><td>{account.freshness}</td></tr>)}
      </tbody></table></div></Panel>
      <section className="panel g3-video-table" aria-labelledby="data-films-heading">
        <div className="panel-head"><div><h2 id="data-films-heading">{companyTop?'起量和投流的片子':title}</h2>{companyTop&&<small>其余片子进到组或人里看</small>}</div>
          {!companyTop&&<div className="g3-toolbar"><Segments label="片子筛选" options={v.filters}/>{data.accounts.length>1&&<select aria-label="按号筛选" value={filterAccount} onChange={event=>onAccount(event.target.value)}><option value="">全部号</option>{data.accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select>}</div>}
        </div>
        <div className="table-wrap"><table className="data-table"><thead><tr><th>作品封面与标题</th><th>商品</th><th>播放</th><th>点赞 / 转发</th><th>成交 GMV</th><th>操作</th></tr></thead><tbody className="mrows">
          {table.map(film=><tr key={film.id} data-i={film.id}><td><div className="g3-work"><Cover film={film}/><div><b>{film.title}</b><small>{[film.duration==null?'':film.duration+' 秒',date.format(film.publishedAt)].filter(Boolean).join(' · ')}</small></div></div></td><td>{film.product?<span className="tag">{film.product}</span>:'—'}</td><td>{number(film.plays)}</td><td>{number(film.likes)} / {number(film.shares)}</td><td>—</td><td><div className="g3-toolbar"><button className="g3-button" onClick={event=>onWatch(film,event)}>看片</button><button className="g3-button" onClick={()=>onReview(film)}>作品复盘</button>{canAssign&&film.canRewrite&&<button className="g3-button desktop-assign" onClick={()=>onAssign(film)}>派人仿写</button>}</div></td></tr>)}
        </tbody></table></div>
        {!table.length&&<p className="g3-empty">这里还没有片子</p>}
      </section>
    </>}
    {review&&<Review film={review} close={()=>onReview()} watch={()=>onWatch(review)} assign={canAssign&&review.canRewrite?()=>{onReview();onAssign(review);}:undefined}/>}
    {children}
  </main>;
}
