import type {EditingHealth,EditingPackName} from '../../shared/editing/editing-dist-ui';

export type EditingPack=EditingPackName;
type Versions=Record<Exclude<EditingPack,'asr'>,string|null>&{asr?:string|null};
export type EditingInstall={phase:'download'|'verify'|'place'|null;doneBytes:number;totalBytes:number};
export type EditingState={
  enabled:boolean;
  install:EditingInstall;
  pendingSwitch:{pack:EditingPack;from:string|null;to:string;kind:'upgrade'|'rollback';busyCount:number}|null;
  paused:{source:'server'|'upgrade';reason:string|null}|null;
  group:{id:string;name:string}|null;
  versions:Versions;
  previousVersions:Versions;
  targetVersions:Versions;
  lastError?:{at:string;message:string}|null;
  lastSyncAt?:string|null;
  appliedConfig?:{groupId:string;version:number}|null;
  busyCount?:number;
};
export type EditingPrompts={windows:{code:string;name:string;text:string}[];hub:string};
export interface EditingBridge {
  getState():Promise<EditingState>;
  setEnabled(input:{enabled:boolean}):Promise<EditingState>;
  check():Promise<EditingHealth>;
  getPrompts():Promise<EditingPrompts>;
  switchVersion(input:{pack:EditingPack;version:string}):Promise<EditingState>;
  cancelSwitch(input:{pack:EditingPack}):Promise<EditingState>;
}

export function supportsEditingPage(host:EditingBridge,state:EditingState){
  return !!state?.install&&'pendingSwitch' in state&&'paused' in state&&'group' in state&&
    !!state.versions&&!!state.previousVersions&&!!state.targetVersions&&
    [host.setEnabled,host.check,host.getPrompts,host.switchVersion,host.cancelSwitch].every(method=>typeof method==='function');
}

export const editingBridge=()=>window.haomaiBridge?.isMock?undefined:window.haomaiBridge?.editDist;
