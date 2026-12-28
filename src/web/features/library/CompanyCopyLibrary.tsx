import * as Dialog from '@radix-ui/react-dialog';
import {useEffect,useState,type ReactNode} from 'react';
import {COPY_LIBRARY_FREQUENT_USES,type CopyCard,type CopyDetail,type CopyLibraryView,type CopySort,type CopyTier} from '../../../shared/workspace/copy-library';
import {Avatar} from '../../components/Avatar';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import '../../styles/company/company-gemini-3.css';

const tiers=['own','company','benchmark'] as const;
const sorts=[['talents','用的达人最多'],['plays','播放最高'],['recent','最新']] as const;
const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
const num=(n:number)=>n.toLocaleString('en-US');

type Props={data?:CopyLibraryView;category:string|null;sort:CopySort;loading:boolean;error:string;canRewrite:boolean;
  onTalent:(id:string)=>void;onCategory:(name:string)=>void;onSort:(sort:CopySort)=>void;onMore:(tier:CopyTier)=>void;
  onCopy:(card:CopyCard)=>void;onRewrite:(card:CopyCard)=>void;getDetail:(card:CopyCard)=>Promise<CopyDetail>;children?:ReactNode};

export function CompanyCopyLibrary({data,category,sort,loading,error,canRewrite,onTalent,onCategory,onSort,onMore,onCopy,onRewrite,getDetail,children}:Props) {
  const [open,setOpen]=useState<CopyCard>(),[detail,setDetail]=useState<CopyDetail>(),[detailError,setDetailError]=useState('');
  useEffect(()=>{
    if(!open)return;
    let live=true;
    void getDetail(open).then(detail=>{if(live)setDetail(detail);}).catch(e=>{if(live)setDetailError(e.message);});
    return()=>{live=false;};
  },[open]);
  const close=()=>{setOpen(undefined);setDetail(undefined);setDetailError('');};
  const selected=data?.talents.find(t=>t.id===data.talentId);
  const names=[selected?selected.name+'自己的':'自己的','公司别的达人的','别人的爆款'];
  return <main className="company-nav-width g3 g3-copy" aria-busy={loading}>
    <CompanyPageHead title="文案库" section="爆款与复刻" metric={data&&<><b>{num(data.totalOurs)}</b> 条文案</>}/>
    <div className="g3-toolbar"><small>写谁</small><div className="g3-copy-talents">
      {data?.talents.map(talent=><button key={talent.id} className="g3-button" aria-label={talent.name} aria-pressed={data.talentId===talent.id} onClick={()=>onTalent(talent.id)}><Avatar user={talent} size={34} imageUrl={talent.avatarUrl} avatarCropped={talent.avatarCropped}/><span>{talent.name}</span></button>)}
    </div></div>
    <div className="g3-toolbar">
      <div className="seg" role="group" aria-label="品类">{data?.categories.map(item=><button key={item.name} title={item.products.join(' / ')} aria-pressed={category===item.name} onClick={()=>onCategory(item.name)}>{item.name} <small>{num(item.count)}</small></button>)}<button aria-pressed={category===''} onClick={()=>onCategory('')}>全部</button></div>
      <div className="seg" role="group" aria-label="排序">{sorts.map(([id,label])=><button key={id} aria-pressed={id===sort} onClick={()=>onSort(id)}>{label}</button>)}</div>
    </div>
    {error&&<p className="notice-banner" role="alert">{error}</p>}{!data&&!error&&<p role="status">正在读文案…</p>}
    {data&&tiers.map((tier,i)=>{
      const page=data.tiers[tier];
      return <section className="panel" key={tier} aria-label={['自己的文案','公司文案','别人的爆款'][i]}>
        <div className="panel-head"><div><h2>{names[i]}</h2><small>{num(page.total)} 条{category&&' · '+category}</small></div></div>
        <div className="mini-cards">{page.items.map(card=><article className="mini-card" key={card.kind+':'+card.id} data-copy-id={card.id}>
          <div className="g3-copy-meta">{card.kind==='ours'?<><span className="tag">{card.product}</span><small>{card.uses>=COPY_LIBRARY_FREQUENT_USES?'常用 · ':''}最近 {date.format(card.recent)} · {num(card.uses)} 次 · {card.talentIds.length} 个达人{card.plays===null?'':' · 最高 '+num(card.plays)+' 播放'}</small></>:<><span className="tag">对标</span><small>{[card.platform==='wechat'?'视频号':card.platform==='douyin'?'抖音':'拖进来的',card.author,card.likes==null?'':num(card.likes)+' 赞',card.shares==null?'':num(card.shares)+' 转发'].filter(Boolean).join(' · ')}</small></>}</div>
          <p>{card.preview}</p>
          <div className="g3-toolbar"><button className="g3-button" disabled={loading} onClick={()=>setOpen(card)}>看全文</button><button className="g3-button" disabled={loading} onClick={()=>onCopy(card)}>用原文</button>{canRewrite&&<button className="g3-button" disabled={loading} onClick={()=>onRewrite(card)}>仿写一版</button>}</div>
        </article>)}</div>
        {!page.items.length&&<p className="g3-empty">{i===0?'这位达人在这个品类还没有文案':i===1?'公司里还没人写过':'还没收别人的'}</p>}
        {page.nextCursor!==null&&<button className="g3-button g3-more" disabled={loading} onClick={()=>onMore(tier)}>再看 12 条 <small>· 还有 {num(page.total-page.items.length)}</small></button>}
      </section>;
    })}
    {open&&<Dialog.Root open onOpenChange={value=>{if(!value)close();}}><Dialog.Overlay className="g3-overlay"/><Dialog.Content className="g3-drawer" aria-describedby={undefined}>
      <div className="panel-head"><Dialog.Title>文案全文</Dialog.Title><Dialog.Close className="g3-button" aria-label="关闭全文">×</Dialog.Close></div>
      {detail?<><p className="g3-copy-full">{detail.text}</p>{detail.accounts.map(account=><p key={account.talent}>{[account.talent,...account.names].filter(Boolean).join(' · ')}</p>)}</>:detailError?<p role="alert">{detailError}</p>:<p role="status">正在读全文</p>}
      <div className="g3-toolbar"><button className="g3-button" onClick={()=>onCopy(open)}>用原文</button>{canRewrite&&<button className="g3-button" onClick={()=>{close();onRewrite(open);}}>仿写一版</button>}</div>
    </Dialog.Content></Dialog.Root>}
    {children}
  </main>;
}
