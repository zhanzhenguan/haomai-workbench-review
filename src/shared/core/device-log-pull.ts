export const logPullVersion='1.2.47';
export const logPullMaxBytes=10*1024*1024;

export type LogArchive={id:string;receivedAt:number;bytes:number};
export type DeviceLogPull =
  | {state:'unsupported'|'idle'|'waiting'|'uploading'|'expired'|'failed';archive?:LogArchive}
  | ({state:'received'}&LogArchive);
