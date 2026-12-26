import {z} from 'zod';

export const editingChecks=['tools','disk','share','codex','internet','material','queue'] as const;
export type EditingCheckKey=typeof editingChecks[number];
const previousChecks=['tools','memory','disk','share','gpu','codex','internet','material','queue'] as const;
export const editingHealthSchema=z.object({
  at:z.union([z.iso.datetime({offset:true}),z.number().int().nonnegative().max(8.64e15)]),
  items:z.preprocess(rows=>{
    // Older hosts and saved reports used the same ordered nine checks.
    if(Array.isArray(rows)&&rows.length===previousChecks.length&&rows.every((row,i)=>row?.key===previousChecks[i]))
      return rows.filter(row=>row.key!=='memory'&&row.key!=='gpu');
    return rows;
  },z.array(z.object({key:z.enum(editingChecks),status:z.enum(['ok','warn','bad']),value:z.record(z.string(),z.unknown())}))
    .length(editingChecks.length).refine(items=>items.every((item,i)=>item.key===editingChecks[i]))),
});
export type EditingHealth=z.infer<typeof editingHealthSchema>;
export type EditingCheckItem=EditingHealth['items'][number];
export const editingSteps=['领到','听写','选镜头','配网络素材','加字幕和封面','出成片','交件'] as const;
const stageSteps:Record<string,number>={claim:1,prep:2,sheets:4,build:5,publish:7};
export const stepForStage=(stage:string|null|undefined)=>stage?stageSteps[stage]:undefined;
export const editingResourcePacks=['v5','render','ocr','asr'] as const;
export const editingPacks=['app',...editingResourcePacks] as const;
export type EditingPackName=typeof editingPacks[number];
export type EditingRelease={pack:EditingPackName;version:string;publishedAt:string;ownGroupOnly:boolean};

export const editingHelpReasonLimit=200;
// 中枢每 60 分钟巡检，巡检和等答告警都再留 30 分钟。
export const editingPatrolAlertAfterMs=90*60_000;
export type EditingHelpRequest={
  eventId:string;
  at:string;
  group:{id:string;name:string};
  source:'hub'|'window';
  window:string;
  severity:'block'|'ask';
  question:string;
  taskId:string|null;
  title:string|null;
  status:'open'|'closed';
  closedAt:string|null;
  closedBy:string|null;
  reason:string|null;
};

export const editingDeliveryModes=['draft','mp4'] as const;
export type EditingDeliveryMode=typeof editingDeliveryModes[number];
export type EditingDeliveryRule={
  schemaVersion:1;
  default:EditingDeliveryMode;
  bySender:Record<string,EditingDeliveryMode>;
};
export type EditingDeliverySettings={
  rule:EditingDeliveryRule;
  revision:number;
  members:{id:string;name:string}[];
};
