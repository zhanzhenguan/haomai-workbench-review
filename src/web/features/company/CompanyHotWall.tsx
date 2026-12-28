import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useState,type MouseEvent,type ReactNode} from 'react';
import type {useDashboard} from '../../hooks/dashboard';
import type {BenchmarkUI} from '../data/BenchmarkUI';
import {CoverImage} from '../../components/CoverImage';
import {HotRemoveButton, HotRemoved} from '../hot/HotRemoval';
import {ManagedVideo} from '../make/ManagedVideo';
import {companyPaths} from '../../utils/company-navigation';
import {useBuildNavigation} from '../../utils/build-refresh';
import {goPage} from '../../hooks/video-read';
import '../../styles/company/company-gemini-3.css';

const uncategorized='未分类';
const num=(n:number)=>n.toLocaleString('en-US');
type Props={dashboard:ReturnType<typeof useDashboard>;bench:BenchmarkUI;isLibrary:boolean;admin:boolean};

function VideoCard({title,product,cover,rank,tags,stats,duration,open,children}:{title:string;product:string;cover?:string;rank:number;tags:string[];stats:string[];duration?:string;open:()=>void;children:ReactNode}) {
  return <article className="video-card">
    <button className="video-thumb-wrap" aria-label={'预览 '+title} onClick={open}>
      {cover&&<CoverImage src={cover} alt="" loading="lazy"/>}
      <span className="vc-top-badges"><span className="vc-pill">#{rank}</span><span>{tags.filter(Boolean).map(tag=><span className="vc-pill" key={tag}>{tag}</span>)}</span></span>
      <span className="vc-play-fab" aria-hidden="true">▶</span>
      {(stats.length>0||duration)&&<span className="vc-bottom-stats"><span>{stats.join(' · ')}</span>{duration&&<span className="vc-pill dur">{duration}</span>}</span>}
    </button>
    <div className="video-card-body"><button className="g3-text-button video-card-title" title={title} onClick={open}>{title}</button><small>{product}</small><div className="video-card-actions">{children}</div></div>
  </article>;
}

function BenchmarkDetails({bench}: {bench:BenchmarkUI}) {
  const v=bench.values(), detail=v.benchmarkDetail;
  if(!v.isBenchmarkDetail)return null;
  const close=()=>bench.close();
  return <Dialog.Root open onOpenChange={open=>{if(!open)close();}}>
    <Dialog.Overlay className="g3-overlay"/>
    <Dialog.Content className="g3-modal g3-benchmark-modal" aria-describedby={undefined}>
      <div className="panel-head"><Dialog.Title>对标详情</Dialog.Title><Dialog.Close className="g3-button" aria-label="关闭">×</Dialog.Close></div>
      <div className="g3-benchmark-detail">
        <div className="g3-preview-stage">
          {detail.vid?<ManagedVideo src={detail.vid} controls playsInline onError={bench.run(detail.renew)}/>:<>{detail.img&&<CoverImage src={detail.img} alt=""/>}<p role="status">{detail.previewMessage}</p>{!detail.previewBusy&&<button className="g3-button" onClick={bench.run(detail.renew)}>重试预览</button>}</>}
        </div>
        <div>
          <h3>{detail.title}</h3><p className="g3-benchmark-author">{[detail.authorLine,detail.dur].filter(Boolean).join(' · ')}</p><span className="tag">{detail.productLabel}</span>
          <div className="g3-toolbar">
            {detail.canEdit&&<><button className="g3-button" onClick={v.editBenchmarkProduct}>改产品</button><button className="g3-button" onClick={v.editBenchmarkText}>改文案</button></>}
            {detail.hasShare&&<><button className="g3-button" onClick={v.openBenchmarkOrigin}>打开原视频</button><button className="g3-button" onClick={detail.copyLink}>复制链接</button></>}
            {detail.canDelete&&<button className="g3-button" onClick={v.removeBenchmark}>{detail.deleteLabel}</button>}
            {bench.role==='Leader'&&<button className="g3-button" onClick={detail.act}>派人仿写</button>}
          </div>
          {v.benchmarkEditingProduct&&<div className="g3-toolbar" aria-label="选产品">{v.benchmarkProductChoices.map((choice:{name:string;cls:string;pick:()=>void})=><button key={choice.name} className="g3-button" aria-pressed={choice.cls==='on'} onClick={choice.pick}>{choice.name}</button>)}<button className="g3-button" onClick={v.benchmarkOtherProduct}>别的…</button></div>}
          <div className="g3-benchmark-text"><b>文案</b>{v.benchmarkEditingText?<><textarea aria-label="文案" value={v.benchmarkText} onChange={v.setBenchmarkText}/><button className="g3-button" onClick={v.saveBenchmarkText}>存好</button></>:<><p>{detail.text}</p>{detail.text&&<button className="g3-button" onClick={v.copyBenchmarkText}>复制文案</button>}</>}</div>
          {detail.hasStats&&<dl className="g3-review-metrics">{[['点赞','l'],['转发','s'],['收藏','f'],['评论','c']].map(([label,key])=><div key={key}><dt>{label}</dt><dd>{detail.current?.[key]??detail.st[key]}</dd>{detail.current&&<small>收进来时 {detail.st[key]}</small>}</div>)}</dl>}
          <small>{detail.statsNote}</small><p>{detail.collectorLine}</p>
          {detail.done.length>0&&<div><b>仿写出片</b>{detail.done.map((item:{p:string;a:string;n:string},i:number)=><p key={i}>{item.p} · {item.a} {item.n}</p>)}</div>}
        </div>
      </div>
    </Dialog.Content>
  </Dialog.Root>;
}

export function CompanyHotWall({dashboard,bench,isLibrary,admin}:Props) {
  const [product,setProduct]=useState(''),[showAll,setShowAll]=useState(false),[uncategorizedOnly,setUncategorized]=useState(false);
  const v=dashboard.v, b=bench.values();
  const {press,open}=useBuildNavigation();
  const switchTab=(event:MouseEvent<HTMLAnchorElement>,path:string)=>{
    if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    if(location.pathname!==path)open(event,path,()=>goPage(path));
  };
  const {allHotLabel,toggleHot}=v;
  useEffect(()=>{if(!isLibrary&&allHotLabel==='看全部')toggleHot();},[allHotLabel,isLibrary,toggleHot]);
  const kind=v.hotKinds.find(kind=>kind.sel)?.label;
  const hot=dashboard.data.hot.filter(h=>kind==='流量'?h.traffic:kind==='带货'?!h.traffic:true);
  const products=new Map<string,number>();
  for(const row of hot){const name=row.product||uncategorized;products.set(name,(products.get(name)??0)+1);}
  const byId=new Map(hot.map(h=>[h.id,h]));
  const byProduct=v.hot.filter(h=>!product||(byId.get(h.id)?.product||uncategorized)===product);
  const catalog=[...new Map<string,any>(b.benchmarkCards.map((row:any)=>[row.id,row])).values()];
  const rail=isLibrary?Object.entries(bench.data.categoryCounts??{}).map(([name,count])=>[name||uncategorized,Number(count),name] as const):
    [...products].map(([name,count])=>[name,count,name] as const);
  const selected=isLibrary?(uncategorizedOnly?uncategorized:bench.state.category):product;
  const selectProduct=(key:string,label:string)=>{
    if(!isLibrary){setProduct(key);return;}
    setUncategorized(!key&&label===uncategorized);bench.filter({category:key});
  };
  const festivals: {id:string;name:string;date:string;products:string[]}[]=bench.data.festivals;
  const activeFestival=festivals.find(f=>f.id===bench.state.festivalId);
  return <div className="company-nav-width g3 g3-hot-wall">
    <nav className="company-tabs" aria-label="页内导航">
      <a href={companyPaths.hot} aria-label={admin?'公司爆款':'本组爆款'} aria-current={!isLibrary?'page':undefined} data-perf="nav-hot" onPointerDown={press} onClick={event=>switchTab(event,companyPaths.hot)}>{admin?'公司爆款':'本组爆款'}</a>
      <a href={companyPaths.benchmarks} aria-label="公司对标库" aria-current={isLibrary?'page':undefined} onPointerDown={press} onClick={event=>switchTab(event,companyPaths.benchmarks)}>公司对标库{bench.loaded&&<b className="company-page-badge">{b.benchmarkTotal}</b>}</a>
    </nav>
    {!isLibrary?<>
      {b.festivalReminders.map((reminder:{id:string;title:string;products:string;open:()=>void})=><button key={reminder.id} className="notice-banner" onClick={reminder.open}><b>接下来 {reminder.title}</b><span>{reminder.products}</span></button>)}
      <div className="g3-toolbar"><div className="seg" role="group" aria-label="爆款分类">{v.hotKinds.map(kind=><button key={kind.label} aria-pressed={kind.sel} onClick={()=>{kind.pick();setProduct('');}}>{kind.label}</button>)}</div><button className="g3-button" onClick={()=>setShowAll(all=>!all)}>{showAll?'收起':'看全部'}</button>{admin&&<HotRemoved scope="company"/>}</div>
    </>:<>
      <div className="g3-toolbar" aria-label="节日">{festivals.map(festival=><button className="g3-button" key={festival.id} aria-pressed={festival.id===activeFestival?.id} onClick={()=>bench.set({festivalId:festival.id===activeFestival?.id?null:festival.id})}>{festival.name}</button>)}</div>
      {activeFestival&&<div className="notice-banner"><b>{activeFestival.name}</b><span>{activeFestival.products.join('、')}</span><button className="g3-button" onClick={b.useFestival}>看适合的对标</button></div>}
      <div className="g3-toolbar">
        <input type="search" aria-label="搜索对标" placeholder="搜标题、作者、文案" value={b.benchmarkQuery} onChange={b.setBenchmarkQuery}/>
        {b.benchmarkFilters.map((f:{label:string;value:string;options:{label:string;cls:string;pick:()=>void}[]})=><label key={f.label}>{f.label} <select aria-label={f.label} value={f.options.findIndex(o=>o.cls==='on')} onChange={event=>{if(f.label==='产品')setUncategorized(false);f.options[Number(event.target.value)]?.pick();}}>{f.options.map((o,i)=><option key={o.label} value={i}>{o.label}</option>)}</select></label>)}
        {!admin&&<div className="seg" role="group" aria-label="对标来源">{b.benchmarkScopes.map((scope:{label:string;cls:string;pick:()=>void})=><button key={scope.label} aria-pressed={scope.cls==='on'} onClick={scope.pick}>{scope.label}</button>)}</div>}
        {b.festivalFilter&&<button className="g3-button" onClick={b.clearFestivalFilter}>{b.festivalFilterLabel} ×</button>}
      </div>
      <section className="panel"><div className="panel-head"><h2>本月谁找的对标最好用</h2><button className="g3-button" onClick={b.openBenchmarkRank}>看排行</button></div>
        <div className="g3-rank-preview">{b.benchmarkTopRank.map((row:{place:number;n:string;g:string;im:number;h:number})=><span key={row.place}><b>{row.place} · {row.n}</b><small>{row.g} · 仿写 {row.im} 次 · 爆款 {row.h} 条</small></span>)}{!b.benchmarkTopRank.length&&<small>暂无排行数据</small>}</div>
      </section>
    </>}
    <div className="video-wall-layout">
      <aside className="product-rail" aria-label="按产品筛选">
        <button className="product-rail-item" aria-pressed={!selected} onClick={()=>selectProduct('','全部')}><b>全部</b><small>{isLibrary?b.benchmarkTotal:hot.length} 条</small></button>
        {rail.map(([label,count,key])=><button className="product-rail-item" key={label} aria-pressed={selected===label} onClick={()=>selectProduct(key,label)}><b>{label}</b><small>{count} 条</small></button>)}
      </aside>
      <div>
        <div className="video-grid">{isLibrary?catalog.filter(row=>!uncategorizedOnly||!row.category).map((row,i)=>{
          const tags=festivals.filter(f=>f.products.includes(row.category)).map(f=>f.name).slice(0,1);
          const stats=[['播','plays'],['赞','likes'],['转','shares']].flatMap(([label,key])=>{const stat=row.currentStats?.[key]?.raw??row.initialStats?.[key]?.raw;return stat==null?[]:[label+' '+stat];});
          return <VideoCard key={row.id} title={row.title} product={row.category||uncategorized} cover={row.img} rank={i+1} tags={[row.plat,...tags]} stats={stats} duration={row.dur} open={row.open}>
            {admin&&row.canEdit&&<button className="g3-button" onClick={row.act}>改产品</button>}{admin&&row.canDelete&&<button className="g3-button" onClick={row.second}>{row.deleteLabel}</button>}
            {!admin&&<><button className="g3-button" onClick={row.act}>派人仿写</button>{row.hasShare&&<button className="g3-button" onClick={row.second}>打开原视频</button>}</>}
          </VideoCard>;
        }):byProduct.slice(0,showAll?undefined:6).map(row=>{
          const raw=byId.get(row.id);
          if(!raw)return null;
          const stats=[['播',raw.plays],['赞',raw.likes],['转',raw.shares]].flatMap(([label,value])=>typeof value==='number'?[label+' '+num(value)]:[]);
          return <VideoCard key={row.id} title={raw.displayName||raw.title||row.product} product={raw.product||uncategorized} cover={row.img} rank={row.n} tags={[raw.traffic?'流量':'带货','视频号']} stats={stats} open={row.open}>
            {admin?<HotRemoveButton id={row.id} scope="company"/>:<button className="g3-button" onClick={row.assign}>派人仿写</button>}
          </VideoCard>;
        })}</div>
        {isLibrary?(!bench.loaded?<p role="status">正在读取对标库</p>:!catalog.length?<p className="g3-empty">没有符合条件的对标</p>:null):(!dashboard.loaded?<p role="status">正在读取爆款</p>:!byProduct.length?<p className="g3-empty">{product?'这个产品暂无爆款':v.hotEmptyText}</p>:null)}
        {isLibrary&&b.benchmarkMore&&<button className="g3-button g3-more" onClick={b.loadMoreBenchmarks}>再看 60 条</button>}
      </div>
    </div>
    {isLibrary&&<BenchmarkDetails bench={bench}/>}
  </div>;
}
