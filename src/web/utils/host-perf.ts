import {HOST_PERF_NAMES} from '../../shared/core/host-perf-names';
import {bridgeLabel} from '../../shared/core/perf-labels';
import type {PerfRow} from '../../shared/core/perf';

const names=new Set<string>(HOST_PERF_NAMES);
const labels:Record<string,string>={
  'workflow.tick.start':'交件检查：开始','workflow.tick.end':'交件检查：结束','workflow.tick.watchdog':'交件检查：看门狗放行',
  'workflow.skip.busy':'交件检查：前台忙','workflow.skip.running':'交件检查：本轮未结束','workflow.skip.pending_io':'交件检查：旧读盘未收尾','workflow.busy_override':'交件检查：忙超时仍收件',
  'workflow.job.done':'交件检查：本条结束','workflow.job.timeout':'交件检查：本条超时续算','workflow.job.cancelled':'交件检查：本条已中止','workflow.job.error':'交件检查：本条失败','workflow.job.ready':'交件检查：已报做好',
  'workflow.wait.queue':'交件等待：队列读取','workflow.wait.match':'交件等待：匹配记录','workflow.wait.manifest':'交件等待：交付清单','workflow.wait.hash':'交件等待：资源哈希',
  'workflow.wait.receipt':'交件等待：收据校验','workflow.wait.export':'交件等待：成片识别与保存','workflow.wait.prefetch':'交件等待：预拷','workflow.wait.preview':'交件等待：预览',
  'workflow.wait.recovery':'交件等待：撤回锁恢复','workflow.wait.registration':'交件等待：原片指纹登记','workflow.wait.maintenance':'交件等待：后台维护','workflow.jobs.processed':'交件检查：已处理条数',
  'main.stall':'主进程卡顿','main.other':'其他','main.startup':'启动准备',
  'bridge.editing_status':'剪辑：读进度','bridge.drafts_list':'剪映草稿：读列表',
  'bridge.digital_human_state':'数字人：读状态','bridge.extract_list':'提取：读列表','bridge.extract_get_folder':'提取：读文件夹',
  'ipc.bridge':'桥接分发','ipc.shell':'宿主设置','ipc.publish_ack':'发布进度确认',
  'ipc.perf_document_ready':'页面首帧确认','ipc.perf_frame_ready':'窗口重画确认',
};
export const hostPerfLabel=(name:string)=>labels[name]||(name.startsWith('bridge.')?bridgeLabel(name.slice(7)):name);
interface Buffer {record(input:Partial<PerfRow>&Pick<PerfRow,'kind'|'name'|'page'|'status'>,ms:number):void}
const duration=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=86400000;
/** Rebuild both records and steps. No caller text or extra fields enter telemetry. */
export function ingestHostPerf(buffer:Buffer,input:unknown,page:string):void {
  if(!Array.isArray(input))return;
  for(const record of input.slice(0,500)){
    if(!record||record.kind!=='host'||!names.has(record.name)||!duration(record.ms)||typeof record.ok!=='boolean'||!Number.isSafeInteger(record.at)||record.at<0)continue;
    const base={page,last:record.at,status:record.ok?'ok':'fail',server:0,road:0};
    buffer.record({...base,kind:'host',name:record.name,local:record.ms},record.ms);
    if(record.name!=='main.stall')continue;
    const steps=new Map<string,number>();
    if(Array.isArray(record.steps))for(const step of record.steps.slice(0,16))if(step&&names.has(step.name)&&duration(step.ms)&&typeof step.ok==='boolean')steps.set(step.name,Math.max(steps.get(step.name)||0,step.ms));
    if(!steps.size)steps.set('main.other',record.ms);
    for(const [name,ms] of steps)buffer.record({...base,kind:'stall',name,local:ms},ms);
  }
}
