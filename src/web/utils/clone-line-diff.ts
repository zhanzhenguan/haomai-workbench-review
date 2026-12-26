// Light-list lines are bounded to 20 Unicode characters. Keep unchanged runs,
// including runs between two product replacements, out of the strike-through.
export function lineChanges(original:string,text:string){
 const a=Array.from(original),b=Array.from(text),width=b.length+1,dp=new Uint16Array((a.length+1)*width);
 for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)dp[i*width+j]=a[i]===b[j]?1+dp[(i+1)*width+j+1]:Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
 const runs:{original:string;text:string;changed:boolean}[]=[];
 const add=(old:string,next:string,changed:boolean)=>{const last=runs.at(-1);if(last?.changed===changed){last.original+=old;last.text+=next;}else runs.push({original:old,text:next,changed});};
 let i=0,j=0;
 while(i<a.length||j<b.length){
  if(i<a.length&&j<b.length&&a[i]===b[j]){add(a[i],b[j],false);i++;j++;}
  else if(i<a.length&&(j===b.length||dp[(i+1)*width+j]>=dp[i*width+j+1]))add(a[i++],'',true);
  else add('',b[j++],true);
 }
 return runs;
}
