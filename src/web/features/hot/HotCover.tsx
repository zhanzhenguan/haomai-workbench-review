import {useState} from 'react';
import {CoverImage} from '../../components/CoverImage';

/** Ranking cards never replace a protected cover with an unready hover video. */
export function HotCover({src,alt}:{src:string;alt:string}){
  const [failed,setFailed]=useState<string>();
  return <span className="hot-cover">{!src||failed===src?<span className="hot-cover-placeholder" role="img" aria-label={alt+' · 暂无封面'}>暂无封面<span>点开看视频和文案</span></span>:<CoverImage src={src} alt={alt} onError={()=>setFailed(src)}/>}</span>;
}
