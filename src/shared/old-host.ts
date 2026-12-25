// 好麦（Electron）默认 User-Agent 里有“程序名/版本 Chrome/… Electron/…”；浏览器里没有 Electron 标记。
// 1.2.56 及以前 autoInstallOnAppQuit 都是 false：关掉重开不会自动装，只能点更新卡片。提门槛只改 below。
const oldHostNotice={
  below:[1,2,56],
  install:'你的好麦版本太旧，请点好麦「新版下好了」卡片上的「重启装上」',
} as const;
export function hostVersionFromAgent(agent:string):[number,number,number]|null{
  if(!/\bElectron\/\d/.test(agent))return null;
  const match=/\/(\d{1,5})\.(\d{1,5})\.(\d{1,5})\s+Chrome\//.exec(agent);
  return match?[Number(match[1]),Number(match[2]),Number(match[3])]:null;
}
function belowVersion(version:readonly number[],limit:readonly number[]){
  for(let i=0;i<3;i++)if(version[i]!==limit[i])return version[i]<limit[i];
  return false;
}

export function oldHostMessage(version:ReturnType<typeof hostVersionFromAgent>){
  if(!version||!belowVersion(version,oldHostNotice.below))return null;
  return oldHostNotice.install;
}
