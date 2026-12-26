import {combineAdCoverage,type AdCoverage,type AdFreshness,type AdHour} from '../ad.js';

export type ManagePeriod='today'|'day'|'week'|'month';
export type ManageFilmRanking='ad'|'plays';
export type ManageFilmMetrics={periodPlays:number|null;gold:boolean};
const integerMoney=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
const decimalMoney=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function tenThousands(value:number,step:number){
 const absolute=Math.abs(value),units=Math.floor(absolute/step)+Number(absolute%step>=step/2);
 return (value<0?'-':'')+Math.floor(units/10)+'.'+units%10;
}
export function managePlays(plays:number|null){
 if(plays===null)return '—';
 return Math.abs(plays)>=10_000?tenThousands(plays,1000).replace(/\.0$/,'')+'万':plays.toLocaleString('en-US');
}
/** All management amounts enter as integer fen, including film ad returns. */
export function manageMoney(fen:number|null){
 if(fen===null)return '—';
 if(fen===0)return '¥0';
 const yuan=fen/100;
 return '¥'+(Math.abs(fen)>=1_000_000?tenThousands(fen,100_000)+'万':(Math.abs(yuan)>=100?integerMoney:decimalMoney).format(yuan));
}
export type ManageTotals={salesFen:number|null;salesReadAt?:number|null;salesCoverage:{read:number;expected:number};adCoverage:AdCoverage;adNeedLogin?:boolean;adPaused?:boolean;orders?:number|null;commissionFen?:number|null;costFen:number|null;returnFen:number|null;roi:number|null;plays:number|null;playCoverage?:{read:number;expected:number};count:number;capacity:number;planned:number;published:number};
export type ManagePerson={id:string;name:string;leadId:string|null;leadName:string};
export type ManageLogin={state:'ok'|'lost'|'unknown';lastOkAt:number|null;lostAt:number|null;expiresAt:number|null};
export type ManageAccount=ManageTotals&{id:string;name:string;talentId:string;groupId:string;owner:ManagePerson;avatarUrl:string|null;avatarKey:string|null;violation:boolean;issues:import('./manage-issues.js').ManageIssueFlags;login:ManageLogin};
export type ManageTalent=ManageTotals&{id:string;name:string;avatarUrl:string|null;avatarKey:string|null;accounts:ManageAccount[]};
export type ManageGroup=ManageTotals&{id:string;name:string;leader:string;members:number;talents:ManageTalent[]};
export type ManageData={observedAt?:number;period:ManagePeriod;first:string;last:string;today:string;salesLabel:'卖了';adFreshness:AdFreshness;groups:ManageGroup[];total:ManageTotals;people:ManagePerson[]};
export const compareManageSales=(a:ManageTotals,b:ManageTotals)=>
  a.salesFen===null?b.salesFen===null?0:1:b.salesFen===null?-1:b.salesFen-a.salesFen;
export const manageTotals=(rows:ManageTotals[]):ManageTotals=>{
 const sum=(k:'count'|'capacity'|'planned'|'published')=>rows.reduce((s,r)=>s+r[k],0);
 const sumAd=(k:'costFen'|'returnFen'|'orders'|'commissionFen')=>rows.reduce<number|null>((s,r)=>r[k]==null?s:(s??0)+r[k],null);
 const costFen=sumAd('costFen'),returnFen=sumAd('returnFen');
 const salesCoverage=rows.reduce((c,r)=>({read:c.read+r.salesCoverage.read,expected:c.expected+r.salesCoverage.expected}),{read:0,expected:0});
 const playCoverage=rows.reduce((c,r)=>({read:c.read+(r.playCoverage?.read??0),expected:c.expected+(r.playCoverage?.expected??0)}),{read:0,expected:0});
 const salesReadAt=rows.reduce((at,r)=>Math.max(at,r.salesReadAt??0),0)||null;
 const commissionVisible=rows.some(r=>r.commissionFen!==undefined);
 const commissionFen=rows.some(r=>r.costFen!==null&&r.commissionFen==null)?null:sumAd('commissionFen');
 return {playCoverage,salesReadAt,salesFen:salesCoverage.read?rows.reduce((s,r)=>s+(r.salesFen??0),0):null,salesCoverage,
  adCoverage:combineAdCoverage(rows.map(r=>r.adCoverage)),adNeedLogin:rows.some(r=>r.adNeedLogin),adPaused:rows.some(r=>r.adPaused),orders:sumAd('orders'),
  ...(commissionVisible?{commissionFen}:{}),costFen,returnFen,roi:costFen&&returnFen!==null?returnFen/costFen:null,
  plays:rows.some(r=>r.plays!==null)?rows.reduce((s,r)=>s+(r.plays||0),0):null,count:sum('count'),capacity:sum('capacity'),planned:sum('planned'),published:sum('published')};
};

export type OverviewFilm={accountId:string;account:string;externalId:string;title:string;coverUrl:string|null;plays:number;likes:number;returnFen:number|null;roi:number|null};
export type OverviewSecondary={
 films:OverviewFilm[];products:{name:string;costFen:number;returnFen:number;coverUrl:string|null}[];hours:AdHour[];
 previous?:{day:string;hours:AdHour[]};salesLastReadAt:number|null;lastRead:number|null;adPaused:boolean;adNeedLogin:boolean;
 yesterdayTop?:{name:string;fen:number};
};
