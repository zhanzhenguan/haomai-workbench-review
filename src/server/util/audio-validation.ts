import { ApiError } from "../auth/auth.js";
// The host sends MP3; PCM WAV is also accepted. Inspect bytes, never a client duration hint.
export function audioSeconds(b:Buffer) {
  const invalid=()=>{throw new ApiError(400,"BAD_AUDIO","声音文件读不了，请重新提取一次");};
  if(b.length<12)return invalid();
  if(b.toString("ascii",0,4)==="RIFF" && b.toString("ascii",8,12)==="WAVE"){
    let rate=0,size=0,offset=12;
    while(offset+8<=b.length){const tag=b.toString("ascii",offset,offset+4),n=b.readUInt32LE(offset+4);if(n>b.length-offset-8)return invalid();if(tag==="fmt "&&n>=16){const format=b.readUInt16LE(offset+8),channels=b.readUInt16LE(offset+10),sampleRate=b.readUInt32LE(offset+12),bits=b.readUInt16LE(offset+22),align=b.readUInt16LE(offset+20);if(![1,3].includes(format)||channels<1||channels>8||sampleRate<1000||sampleRate>384000||![8,16,24,32,64].includes(bits)||format===3&&![32,64].includes(bits)||align!==channels*bits/8)return invalid();rate=b.readUInt32LE(offset+16);if(rate!==sampleRate*align)return invalid();}if(tag==="data")size+=n;offset+=8+n+(n%2);}
    if(rate<=0||size<=0)return invalid();return size/rate;
  }
  let offset=0;
  if(b.toString("ascii",0,3)==="ID3") {if(b.subarray(6,10).some(n=>n>127))return invalid();offset=10+((b[6]<<21)|(b[7]<<14)|(b[8]<<7)|b[9])+((b[5]&16)?10:0);}
  let seconds=0,frames=0;
  while(offset+4<=b.length){if(b.toString("ascii",offset,offset+3)==="TAG"&&b.length-offset===128)break;
    const h=b.readUInt32BE(offset),version=(h>>>19)&3,layer=(h>>>17)&3,bit=(h>>>12)&15,sample=(h>>>10)&3;
    if((h>>>21)!==2047 || version===1 || layer!==1 || bit===0 || bit===15 || sample===3)return invalid();
    const bitrate=(version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bit]*1000;
    const rate=[44100,48000,32000][sample]/(version===3?1:version===2?2:4),samples=version===3?1152:576;
    const length=Math.floor((version===3?144:72)*bitrate/rate)+((h>>>9)&1);
    if(length<4||offset+length>b.length)return invalid();
    const mono=((h>>>6)&3)===3,infoOffset=offset+4+(((h>>>16)&1)?0:2)+(version===3?(mono?17:32):(mono?9:17));
    const signature=b.toString("ascii",infoOffset,infoOffset+4);
    // The first Xing/Info frame contains seek metadata, not another audio frame.
    if(frames!==0||!["Xing","Info"].includes(signature)||infoOffset+4>offset+length)seconds+=samples/rate;
    frames++;offset+=length;
  }
  if(frames<2||offset!==b.length && !(b.length-offset===128&&b.toString("ascii",offset,offset+3)==="TAG"))return invalid();
  return seconds;
}
