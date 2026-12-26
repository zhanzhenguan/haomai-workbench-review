const DAY=86400000;
export const beijingDay=(t:number)=>Math.floor((t+8*3600000)/DAY)*DAY-8*3600000;
