import type {DeviceHealth,Diagnostic} from '../core/device-diagnostics.js';
export interface HealthRow {
  clientId:string;userName:string;deviceName:string;version:string|null;heartbeatAt:number|null;health:DeviceHealth|null;
  receiptMs:number|null;overdue:number;a2eFailures:number;issues:string[];old:boolean;
}
export interface HealthList {devices:HealthRow[];at:number;latest:string|null}
export interface HealthTimeline {records:Diagnostic[];more:boolean}
