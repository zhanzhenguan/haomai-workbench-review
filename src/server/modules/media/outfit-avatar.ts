import sharp from 'sharp';

const options={limitInputPixels:40_000_000,failOn:'warning' as const};

/** White, almost constant columns separate panels; outer white margins do not. */
export async function makeOutfitAvatar(source:Buffer){
 const normalized=await sharp(source,options).rotate().flatten({background:'#fff'}).toColourspace('srgb').removeAlpha().png().toBuffer();
 const meta=await sharp(normalized).metadata(),width=meta.width!,height=meta.height!;
 const scan=await sharp(normalized).resize({width:Math.min(width,960),height:Math.min(height,1600),fit:'inside',withoutEnlargement:true}).raw().toBuffer({resolveWithObject:true});
 const w=scan.info.width,h=scan.info.height,c=scan.info.channels,white:boolean[]=[];
 for(let x=0;x<w;x++){
  let sum=0,squares=0,near=0;
  for(let y=0;y<h;y++){
   const p=(y*w+x)*c,r=scan.data[p],g=scan.data[p+1],b=scan.data[p+2],v=(r+g+b)/3;
   sum+=v;squares+=v*v;if(Math.min(r,g,b)>=242)near++;
  }
  const mean=sum/h;white[x]=near/h>=.97&&mean>=246&&squares/h-mean*mean<=25;
 }
 const first=white.indexOf(false),last=white.lastIndexOf(false),minPanel=Math.max(12,Math.floor(w*.1));
 let panelWidth=width;
 if(first>=0)for(let x=first+minPanel;x<last-minPanel;x++){
  if(!white[x])continue;const start=x;while(x<w&&white[x])x++;
  // JPEG chroma bleed can shift the first near-white column by 1–2 pixels.
  if(x-start>=Math.max(2,Math.round(w*.004))&&x<last-minPanel){panelWidth=Math.max(1,Math.floor((start-2)*width/w));break;}
 }
 // Without a reliable face detector, use the upper 60% of a tall panel.
 // A top-aligned square stays inside that panel and never includes the next one.
 const upper=panelWidth<height?Math.max(1,Math.round(height*.6)):height;
 const side=Math.min(panelWidth,upper),region={left:Math.floor((panelWidth-side)/2),top:0,width:side,height:side};
 const jpeg=await sharp(normalized).extract(region).resize(240,240).jpeg({quality:85}).toBuffer();
 return {jpeg,region,panel:{left:0,top:0,width:panelWidth,height}};
}
