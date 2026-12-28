import {FULL_VIDEO_CHANGED_MESSAGE, publishNeedsReimport} from '../../../shared/publish-failure.js';

export function canRetryPublication(item: any) {
  return item.result === 'failed' && item.can_retry === true && !publishNeedsReimport(item.message);
}

export function publicationFailureSubtitle(uncertainCount: number, canRead: boolean, messages: readonly unknown[]) {
  if (uncertainCount) return canRead ? '系统会继续核对作品列表，请别重复发布' : '当前好麦暂不能自动核对，请先别重发';
  return messages.some(publishNeedsReimport) ? FULL_VIDEO_CHANGED_MESSAGE : '确认没开始的片子可以重发';
}

export type CapturedPublication = {publicationId: string; externalId: string; publishedAt: number};
type RecordToCheck = {publicationId: string; [key: string]: unknown};
type Reader = {readPublishedRecords?: (input: {records: RecordToCheck[]; now: number; includeUnverified?: true}) => Promise<unknown>};

export async function publishReplyWithin<T>(reply:Promise<T>,ms:number,message:string):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([reply,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms);})]);}
  finally{clearTimeout(timer);}
}

// Both bridge versions and the reconcile endpoint accept at most 200 records.
// A failed account/batch must not prevent the rest of a sheet being checked.
export async function readPublicationBatches(host: Reader, records: RecordToCheck[], now: number,onBatch?:(ids:Set<string>,batch:number,total:number,deadline:number)=>void) {
  const unique = [...new Map(records.map(record => [record.publicationId, record])).values()];
  const reconciled = new Map<string, CapturedPublication>();
  const checks=new Map<string,{publicationId:string;complete:true;windowFrom:number;windowTo:number;checkedAt:number}>();
  const unverified = new Map(unique.map(record => [record.publicationId, '还没完成作品列表核对']));
  if (!host.readPublishedRecords) return {reconciled: [], unverified, checks:[], unavailable: true};
  const deadline=Date.now()+90_000,manual='没核对上，请人工去视频号看一眼';
  const read=(input:Parameters<NonNullable<Reader['readPublishedRecords']>>[0])=>{
    const remaining=deadline-Date.now();
    if(remaining<=0)throw Error(manual);
    return publishReplyWithin(host.readPublishedRecords!(input),remaining,manual);
  };
  for (let offset = 0; offset < unique.length; offset += 200) {
    const batch = unique.slice(offset, offset + 200);
    const wanted = new Set(batch.map(record => record.publicationId));
    onBatch?.(wanted,offset/200+1,Math.ceil(unique.length/200),deadline);
    try {
      let result: unknown;
      try {
        result = await read({records: batch, now, includeUnverified: true});
      } catch (error) {
        // Older hosts validate the bridge input strictly. Only retry a rejected
        // optional argument; a browser/read failure must stay unverified.
        const message = String((error as any)?.message || error);
        const invalidInput = (error as any)?.code === 'INVALID_INPUT';
        if (!invalidInput && (!/includeUnverified/.test(message) || !/unrecognized|unknown|unsupported|不支持|未知|无法识别/i.test(message))) throw error;
        result = await read({records: batch, now});
      }
      const found = Array.isArray(result) ? result : (result as any)?.reconciled;
      for(const check of Array.isArray((result as any)?.checks)?(result as any).checks:[]){
        if(wanted.has(check?.publicationId)&&check.complete===true&&[check.windowFrom,check.windowTo,check.checkedAt].every(v=>Number.isSafeInteger(v)&&v>0)&&check.windowFrom<=check.windowTo&&check.windowTo<=check.checkedAt&&check.checkedAt<=now+300000)
          checks.set(check.publicationId,{publicationId:check.publicationId,complete:true,windowFrom:check.windowFrom,windowTo:check.windowTo,checkedAt:check.checkedAt});
      }
      for (const row of Array.isArray(found) ? found : []) {
        if (!wanted.has(row?.publicationId) || typeof row?.externalId !== 'string' || !row.externalId.trim() ||
            !Number.isFinite(row?.publishedAt) || row.publishedAt <= 0 || row.publishedAt > now + 300_000) continue;
        reconciled.set(row.publicationId, {publicationId: row.publicationId, externalId: row.externalId, publishedAt: row.publishedAt});
        unverified.delete(row.publicationId);
      }
      for(const id of Array.isArray((result as any)?.verified)?(result as any).verified:[])
        if(wanted.has(id))unverified.delete(id);
      for (const row of Array.isArray((result as any)?.unverified) ? (result as any).unverified : []) {
        if (wanted.has(row?.publicationId) && !reconciled.has(row.publicationId))
          unverified.set(row.publicationId, typeof row.reason === 'string' ? row.reason : '作品列表还没有唯一对上');
      }
    } catch (error) {
      if(Date.now()>=deadline||(error as Error)?.message===manual){
        for(const row of unique.slice(offset))unverified.set(row.publicationId,manual);
        break;
      }
      for (const row of batch) unverified.set(row.publicationId, '这批作品列表暂时没读到，稍后再核对');
    }
  }
  return {reconciled: [...reconciled.values()], unverified, checks:[...checks.values()], unavailable: false};
}

export function refreshPublicationRun(run: any, items: any[]) {
  const st = {...run.st}, messages = {...run.messages}, publishedTimes = {...run.publishedTimes};
  for (const item of items) {
    if (!run.order.includes(item.video_id)) continue;
    st[item.video_id] = ['published', 'scheduled'].includes(item.result) ? 'ok' : item.result === 'failed' && (item.can_retry===true||item.not_started===1) ? 'failed' : 'uncertain';
    messages[item.video_id] = item.message || '';
    if (item.result === 'published' && item.published_at) publishedTimes[item.video_id] = item.published_at;
  }
  for (const id of run.order) {
    if (!['ok', 'failed', 'uncertain'].includes(st[id])) {
      st[id] = 'uncertain';
      messages[id] = '这条还没收到最终结果，继续核对作品列表';
    }
  }
  const done = run.order.every((id: string) => st[id] === 'ok');
  return {...run, st, messages, publishedTimes, phase: done ? 'done' : 'review'};
}

export function publicationNeedsCheck(item: any, now: number) {
  if(item.autoCheck===false)return false;
  return ['pending', 'uncertain'].includes(item.result) ||
    item.result === 'published' && !(item.externalId || item.external_id) ||
    item.result === 'failed' && !(item.notStarted === true || item.not_started === 1) ||
    item.result === 'scheduled' && Number(item.scheduled_at || item.scheduledAt) <= now;
}

// Server owns the seven-day window and completed-check policy. Native state can
// veto a read earlier, while its account_reads upload is still in flight.
export function publicationLoginReason(item:any,state:any,observedAt:number){
  const problem=state?.problems?.find((p:any)=>p.accountId===(item.accountId||item.account_id)&&['scan_required','not_logged_here'].includes(p.result));
  if(!problem)return '';
  const problemAt=state.status!=='reading'&&state.completedAt||observedAt;
  return (item.accountRead?.lastOkAt??0)>problemAt?'':'号要先扫码';
}

// Do not send new server policy fields to strict 1.2.22/1.2.23 bridge schemas.
export function publicationBridgeRecord(item:any){
  const {autoCheck,autoCheckReason,accountRead,updatedAt,...record}=item;
  return record;
}

export function publishedTimeText(item: any, at: number | undefined, time: string) {
  if (item.scheduled_at && at === item.scheduled_at) return '已发 · 按原定时间 ' + time;
  return (time ? time + ' ' : '') + '发出' + (!time ? ' · 时间待核对' : '');
}
