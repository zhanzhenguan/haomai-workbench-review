// A small stage-specific projection. No full shots, prompts, or dialogue are copied.
export function producerCard(status:string,p:Record<string,any>,link:(key:string)=>string,mode?:string|null){
 if(status!=='running')return undefined;
 const thumbs=p.thumbnails||{},frames=(items:any[])=>items.map(({index,key})=>({index,src:link(key)}));
 if(p.stage==='拆原片'&&thumbs.original?.length)return {frames:frames([...thumbs.original].sort((a,b)=>a.index-b.index))};
 if(p.stage==='写台词'){
  const lines=(p.lines||[]).filter((l:any)=>l.text?.trim());
  const latest=(mode==='remake'?lines.slice(-3).reverse().find((l:any)=>l.original?.trim()&&l.original.trim()!==l.text.trim()):undefined)||lines.at(-1);
  if(latest){
   const original=(latest.original||'').trim(),text=latest.text.trim(),changed=!!original&&original!==text;
   let start=0;
   // Keep an edit past character 20 visible without growing the light-list payload.
   if(mode==='remake'&&changed){const a=Array.from(original),b=Array.from(text);let i=0;while(i<a.length&&i<b.length&&a[i]===b[i])i++;start=Math.max(0,i-8);}
   const clip=(value:string)=>Array.from(value).slice(start,start+20).join('');
   // Compare before clipping: a change after character 20 still counts as a rewrite.
   return {line:{index:latest.index,original:clip(original),text:clip(text),changed}};
  }
 }
 if(p.stage==='出画面'&&thumbs.rendered?.length)return {frames:frames(thumbs.rendered.slice(-8))};
 if(p.stage==='合成'&&thumbs.rendered?.length)return {frames:frames([...thumbs.rendered].sort((a,b)=>a.index-b.index))};
 return undefined;
}
