import {api} from '../../lib/api';
/** Order-independent key sets share both the result and any pending check. */
export class BenchmarkCheckCache {
  private entries=new Map<string,{at:number;items:any[];pending?:Promise<any[]>}>();
  invalidate(){this.entries.clear();}
  constructor(private now=Date.now, private request=(keys:string[])=>api('/benchmarks/check',{method:'POST',body:{keys},timeoutMs:20000})){}
  async check(input:string[]) {
    const keys=[...new Set(input.filter(Boolean))].sort(),key=JSON.stringify(keys);
    const old=this.entries.get(key);
    if(old?.pending)return old.pending;
    if(old && this.now()-old.at<60000)return old.items;
    const entry={at:old?.at??-Infinity,items:old?.items??[],pending:undefined as Promise<any[]>|undefined};
    entry.pending=(async()=>{const items:any[]=[];for(let i=0;i<keys.length;i+=100)items.push(...(await this.request(keys.slice(i,i+100))).items);entry.items=items;entry.at=this.now();return items;})().finally(()=>{entry.pending=undefined;});
    this.entries.clear();this.entries.set(key,entry);return entry.pending;
  }
}
