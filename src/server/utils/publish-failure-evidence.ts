// Audited against 6816bb8 and 1.2.22 d6cb01d. These messages originate before
// the final publish action. A publishing checkpoint / positive receipt vetoes them.
export const legacyFailureRules = [
  {id:'chrome_remaining',exact:'发布用的 Chrome 已关闭，剩下的条目尚未开始'},
  {id:'stopped_unstarted',exact:'停止了，没开始'},
  {id:'stopped_before_send',exact:'停止了，这条没发'},
  {id:'discarded',exact:'这版已删，重新挑一条'},
  {id:'new_page_closed',exact:'browserContext.newPage: Target page, context or browser has been closed'},
  {id:'new_page_protocol',prefix:'browserContext.newPage: Protocol error (Target.createTarget):'},
  {id:'file_chooser',exact:'等待文件选择器超时：点击上传区域后没有触发 fileChooserOpened'},
  {id:'account_not_managed',prefix:'当前微信不管理视频号',suffix:'，尚未发表'},
  {id:'chrome_start',exact:'Chrome 没能启动，尚未发表'},
  {id:'chrome_page',exact:'发布用的 Chrome 没能打开页面，尚未发表'},
  {id:'profile_held',exact:'旧好麦一直占着这个号，等会儿再发'},
] as const;
export function legacyFailureClass(message:string){
  return legacyFailureRules.find(rule=>'exact' in rule?message===rule.exact:
    message.startsWith(rule.prefix)&&(!('suffix' in rule)||message.endsWith(rule.suffix)))?.id;
}
const literal=(value:string)=>"'"+value.replace(/'/g,"''")+"'";
export function legacyFailureMessageSql(column:string){
  return '('+legacyFailureRules.map(rule=>'exact' in rule?`${column}=${literal(rule.exact)}`:
    `(substr(${column},1,${rule.prefix.length})=${literal(rule.prefix)}`+
    ('suffix' in rule?` AND substr(${column},-${rule.suffix.length})=${literal(rule.suffix)}`:'')+')').join(' OR ')+')';
}
// Also used verbatim by migration 24; no inference from missing events alone.
export function noSendEvidenceSql(alias:string,endedAt:string,stageCondition?:string){
  return `NOT EXISTS(SELECT 1 FROM video_events e JOIN publish_jobs j ON j.id=${alias}.job_id
    WHERE e.video_id=${alias}.video_id AND e.type='publishing' AND e.occurred_at>=j.created_at AND e.occurred_at<=(${endedAt})+300000${stageCondition?' AND ('+stageCondition+')':''})
    AND NOT EXISTS(SELECT 1 FROM publications r WHERE r.client_publication_id=${alias}.publication_id AND (r.result IN ('published','scheduled') OR r.external_id IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM video_events e WHERE e.type='publication_result' AND json_extract(e.payload_json,'$.data.publicationId')=${alias}.publication_id
      AND (json_extract(e.payload_json,'$.data.result') IN ('published','scheduled') OR json_extract(e.payload_json,'$.data.externalId') IS NOT NULL))`;
}
