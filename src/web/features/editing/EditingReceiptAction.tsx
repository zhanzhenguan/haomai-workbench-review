import {useEffect,useState} from 'react';
import type {HaomaiBridge} from '../../utils/bridge';

type ReceiptCard = {id:string; taskId:string; fileKey:string; submitterId:string; queueRequestedAt:number; localSubmittedAt?:number};
type Props = {card:ReceiptCard; host:HaomaiBridge; current:()=>boolean; refresh:()=>Promise<void>};

async function recognized(host:HaomaiBridge,card:ReceiptCard) {
  const localOnly=host.capabilities?.editingRecut===1;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const result=await Promise.race([host.editing!.duplicates({files:[{fileKey:card.fileKey}],...(localOnly?{localOnly:true}:{})}),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('核对超时')),6000);})]);
    if(!Array.isArray(result.ownActive)||result.incomplete)return 'unconfirmed';
    const row=result.ownActive.find(row=>row.fileKey===card.fileKey);
    const matches=row&&(row.taskId?row.taskId===card.taskId:!row.canWithdraw&&(row.at===card.queueRequestedAt||row.at===card.localSubmittedAt));
    return matches?'available':'missing';
  }catch{return 'unconfirmed';}finally{clearTimeout(timer);}
}

export function EditingReceiptAction({card,host,current,refresh}:Props) {
  const [state,setState]=useState<'checking'|'missing'|'available'|'receiving'|'failed'|'bound'|'unconfirmed'>('checking');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    setState('checking');
    recognized(host,card).then(result=>{if(active)setState(result);});
    return ()=>{active=false;};
  },[attempt,host,card.id,card.fileKey,card.taskId,card.queueRequestedAt,card.localSubmittedAt]);
  if(state==='receiving'||state==='bound')return <span className="note">{state==='receiving'?'正在核对本机任务':'已对上本机任务，好麦正在等收件回报'}</span>;
  if(state==='unconfirmed')return <button className="bs sm" type="button" onClick={()=>setAttempt(n=>n+1)}>暂时没核对上，重新核对</button>;
  if(state==='missing')return <span className="note">这台电脑没认出当前任务，请找原电脑</span>;
  if(state!=='available' && state!=='failed')return null;
  async function receive(){
    setState('receiving');
    try {
      await refresh();
      if(!current()){setState('missing');return;}
      const resultState=await recognized(host,card);
      if(resultState!=='available'||!current()){setState(resultState==='available'?'missing':resultState);return;}
      const result=await host.bindVideos!({files:[{fileKey:card.fileKey,videoId:card.id}]});
      setState(result?.missingVideoIds?.includes(card.id)?'missing':'bound');
    } catch { setState('failed'); }
  }
  return <button className="bs sm" type="button" onClick={receive}>{state==='failed'?'对号未成功，重试收件':'在这台电脑收件'}</button>;
}
