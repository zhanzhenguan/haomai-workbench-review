import type {SourceRange} from '../clone-range';
import type {CloneStrip} from './clone-types';

// A cropped preview uses local seconds; the range and playhead use source seconds.
export function previewBounds(range:SourceRange,offset:number,videoDuration:number){
 const start=Math.max(0,range.startSec-offset),end=Math.min(videoDuration,range.endSec-offset);
 return end>start?{start,end}:null;
}
export function previewSeek(second:number,range:SourceRange,offset:number,videoDuration:number){
 const bounds=previewBounds(range,offset,videoDuration);return bounds?Math.max(bounds.start,Math.min(Math.max(bounds.start,bounds.end-.001),second-offset)):null;
}
export function stripFrameStyle(strip:CloneStrip,frame:CloneStrip['frames'][number],duration:number,width:number,height:number){
 const ratio=duration>0?(frame.endSec-frame.startSec)/duration:0,frameWidth=width*ratio,scale=Math.max(frameWidth/strip.cellWidth,height/strip.cellHeight);
 // Cover the interval without stretching the image or exposing a neighbour cell.
 const x=frame.x*scale+(strip.cellWidth*scale-frameWidth)/2,y=frame.y*scale+(strip.cellHeight*scale-height)/2;
 return {left:(duration?frame.startSec/duration*100:0)+'%',width:ratio*100+'%',backgroundImage:'url('+JSON.stringify(strip.url)+')',backgroundSize:strip.width*scale+'px '+strip.height*scale+'px',backgroundPosition:-x+'px '+-y+'px'};
}
