import type {ManageAccount,ManageData,ManagePeriod,ManageTotals,OverviewSecondary} from '../../../shared/core/manage';
import {api} from '../../lib/api';

export const periods=[['today','今天'],['day','昨天'],['week','近 7 天'],['month','本月']] as const;
const money=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const wholeYuan=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0});
export const overviewMoney=(fen:number)=>fen===0?'¥0':'¥'+money.format(fen/100);
export const overviewYuan=(yuan:number)=>'¥'+wholeYuan.format(yuan);
export const overviewPeriod=(query:URLSearchParams)=>periods.find(([key])=>key===query.get('boardPeriod'))?.[0]??'today';
export const overviewData={
 read:(period:ManagePeriod,signal:AbortSignal)=>api<ManageData>('/manage?'+new URLSearchParams({period}),{signal,timeoutMs:20_000}),
 secondary:(period:ManagePeriod,group:string,signal:AbortSignal)=>
  api<OverviewSecondary>('/manage/overview?'+new URLSearchParams({period,...(group?{group}:{})}),{signal,timeoutMs:20_000}),
};
export const adUnavailable=(row:Pick<ManageTotals,'adPaused'|'adNeedLogin'>,period:ManagePeriod)=>
 period==='today'&&(row.adPaused===true||row.adNeedLogin===true);

export const metrics = {
 costFen:['消耗','选定日期内匹配到好麦片子的投流花费。','money','海豚投流读数'],
 returnFen:['GMV','选定日期内匹配到好麦片子的投流成交金额。','money','海豚投流读数'],
 roi:['ROI','投流 GMV ÷ 消耗。消耗为 0 时无法计算。','ratio','海豚投流读数'],
 commission:['佣金 ROI','估算净佣金 ÷ 消耗，到 1 回本。','ratio','海豚投流读数、投放后台的佣金与退货率'],
 orders:['订单','选定日期内读到的投流订单。','count','海豚投流读数'],
 idle:['空耗','选定日期内投流素材的空耗。','money','海豚素材明细'],
 salesFen:['全部 GMV','含自然流的带货成交，只算已接进好麦的号。','money','视频号助手带货数据，每号每天最多读 6 次'],
 plans:['加热中计划','正在加热的计划数。','count','海豚投流读数'],
 ctr:['点击率','投流素材的点击率。','ratio','海豚投流读数'],
 planned:['排了','今天已排的发布位置。','count','好麦发布记录'],
 published:['发了','今天有发布记录的位置。','count','好麦发布记录'],
 count:['在养的号','当前纳入管理的带货号。','count','好麦账号管理'],
 offline:['掉线的号','最近一次登录证据显示掉线的号。','count','好麦账号登录记录'],
 violation:['违规的号','最近读到有违规提醒的号。','count','好麦违规提醒'],
 plays:['播放','最近读到的片子播放数。','count','视频号作品数据'],
 views:['浏览数','投流素材的浏览数。','count','海豚投流读数'],
 likes:['点赞','最近读到的片子点赞数。','count','视频号作品数据'],
} as const;
export type Metric=keyof typeof metrics;
export type Numbers=Record<Metric,number|null>;

export function values(row:ManageTotals,accounts:ManageAccount[],missingAd=false):Numbers {
 return {
  costFen:missingAd?null:row.costFen,returnFen:missingAd?null:row.returnFen,roi:missingAd?null:row.roi,
  commission:!missingAd&&(row.returnFen??0)>0&&row.costFen&&row.commissionFen!=null?row.commissionFen/row.costFen:null,
  orders:missingAd?null:row.orders??null,idle:null,salesFen:row.salesFen,plans:null,ctr:null,
  planned:row.planned,published:row.published,count:row.count,
  offline:accounts.filter(a=>a.login.state==='lost').length,violation:accounts.filter(a=>a.violation).length,
  plays:row.plays,likes:null,views:null,
 };
}
