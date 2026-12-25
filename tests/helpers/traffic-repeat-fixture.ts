const accounts = ['分享号','日常号','生活号'];
// 保留 42 行简表中的位置、同名关系、账号和时间。用合成片名、目录和描述。
const schedule = [
  [1,0],[2,0],[3,1],[4,1],[5,2],[6,2],
  [7,0],[8,0],[9,1],[10,1],[11,2],[12,2],
  [13,0],[14,0],[15,1],[16,1],[17,2],[18,2],
  [19,0],[1,0],[2,1],[3,1],[4,2],[5,2],
  [6,0],[7,0],[8,1],[9,1],[20,2],[10,2],
  [12,0],[13,0],[14,1],[15,1],[16,2],[21,2],
  [22,0],[17,0],[11,1],[18,1],[23,2],[24,2],
];
const original=(index:number)=>'合成流量原片'+String(index).padStart(2,'0');
const sheetName=(index:number)=>[21,23,24].includes(index)?original(index):original(index)+'-去重-'+(index===22?2:1);

export function trafficRepeatFixture(){
  const rows=Array.from({length:24},(_,i)=>{
    const index=i+1;
    const filename=[19,22].includes(index)?original(index)+'-去重-abcd0123':sheetName(index);
    return {id:String(index),product:'',file:filename+'.mp4',folderName:filename};
  });
  const lines=schedule.map(([index,account],i)=>({
    id:String(index), filename:sheetName(index)+'.mp4', account:accounts[account],
    date:'2026-11-'+(21+Math.floor(i/6)),time:i%2?'18:00':'05:00',description:'第 '+(i+1)+' 行的测试描述',
  }));
  const text=[
    ['视频路径','视频描述','定时日期','定时时间','是否原创','视频标注','发布账号'],
    ...lines.map(line=>['E:/合成流量/'+line.filename,line.description,line.date,line.time,'是','含AI生成内容',line.account]),
  ].map(cells=>cells.join('\t')).join('\n');
  return {rows,lines,text,accounts:accounts.map((name,i)=>({id:String(i),name}))};
}
