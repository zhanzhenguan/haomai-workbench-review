export type LauncherTalent={talentId:string;name:string;limitFen:number;builtFen:number;unknownCount:number};
export type LauncherMachine={id:string;name:string;online:boolean;lastSeenAt:number|null;state:string;runningTalents:string[];pendingCode:string|null;codeExpiresAt:number|null};
export type LauncherControl={paused:boolean;pausedBy:string|null;pausedAt:number|null};
export type LauncherStatus=LauncherControl&{machines:LauncherMachine[];talents:LauncherTalent[];totals:{builtFen:number;limitFen:number};unknownNames:string[]};
export type LauncherLeaseBusy={name:string;machineName:string};
export type LauncherPrecheck={allowed:true;day:string;builtFen:number;limitFen:number};
