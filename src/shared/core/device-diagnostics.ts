import {z} from 'zod';

export const categories=['receipt','a2e','hifly','publish','update'] as const;
export const stages=['queue','match','manifest','hash','receipt','export','prefetch','preview','recovery','registration','maintenance','submit','resubmit','duplicates','draft-directories','draft-index','draft-register','local-source','local-copy','delivery-verify','delivery-copy','importDrafts','bindVideos','connect','waitReady','readVoices','selectVoice','check','poll','audio','retry-submit','synthesis','worker-retry','window-call-failed','download-failure','remote-status','watchdog-resume','prepare','publish','reconcile','download','install'] as const;
export const errorClasses=['Error','HostError','ApiError','A2eError','HiflyError','TypeError','SyntaxError','RangeError','TimeoutError','AbortError','ZodError','SystemError'] as const;
// The wire carries only a catalog message. Exception text, page content, stack traces and paths never enter it.
export const reasons:Record<string,string>={
  DELIVERY_INVALID:'草稿身份或校验记录不一致',RECEIPT_INVALID:'交件收据缺失或不一致',QUEUE_OWNER:'任务不属于本次登录人',
  CACHE_SOURCE_CHANGED:'草稿清单已变化',VIDEO_DELIVERY_INVALID:'成片交付校验失败',VIDEO_DELIVERY_CHANGED:'交付清单正在变化',
  DELIVERY_MISMATCH:'交件与任务不一致',HASH_MISMATCH:'文件摘要不匹配',FILE_CHANGED:'原文件已变化',DOCUMENT_CHANGED:'文案文件已变化',
  QUEUE_CONFIG_REQUIRED:'未配置可用的共享库',TEST_QUEUE_REQUIRED:'隔离队列未就绪',EDIT_STATE_CHANGED:'重交状态已变化',
  DRAFT_UNKNOWN:'本机没有对应交付',LOCAL_BUSY:'上一批尚未处理完',VIDEO_ALREADY_DELIVERED:'成片已交付',
  JIANYING_RUNNING:'剪映仍在运行',A2E_VOICE_PICKER_UNAVAILABLE:'声音列表没有打开',
  A2E_SUBMIT_GUARD:'提交前校验未通过',A2E_BUSY_NO_RESULT:'账号占用且未找到原结果',A2E_CONNECT_FAILED:'插件连接失败',
  'wrong-account':'飞影账号不符','team-required':'飞影团队未选定','history-forbidden':'飞影历史不可读','retry-history-changed':'飞影历史已变化',
  'watermark':'飞影水印设置需要处理','dark-mode-required':'飞影页面模式需要调整','submit-rejected':'平台拒绝提交','submit-dialog':'平台提交弹窗未完成',
  'session-updated':'平台登录状态已变化','materials-required':'平台缺少素材','limit':'平台用量受限','submission-unknown':'无法确定是否已提交',
  'duration-exceeded':'时长超限','window-timeout':'平台窗口超时','renderer-gone':'平台页面已关闭','window-unresponsive':'平台页面无响应',
  'window-reset':'平台窗口已重建','poll-invalidated':'本轮查询已失效','worker-error':'后台任务失败',
  'A2E-03':'插件需要更新','A2E-05':'配音页面未就绪','A2E-06':'配音页面被占用','A2E-07':'浏览器拒绝助手连接',
  'A2E-08':'A2E 登录失效','A2E-09':'未识别配音页面',
  'A2E-12':'A2E 页面需要验证','A2E-13':'助手连接超时','A2E-14':'助手更新未完成','A2E-15':'多个插件发生冲突','A2E-16':'页面响应缓慢',
  'A2E-17':'本机配对组件未就绪',A2E_PORT_BUSY:'本机助手端口已被占用',
  RECORD_INVALID:'记录文件无效或过大',TASK_INCOMPLETE:'剪辑任务记录不完整',ASSET_LIST_INVALID:'素材清单无效',TRANSFER_HASH:'文件传输校验失败',
  TASK_ID_INVALID:'任务编号无效',DELIVERY_PATH:'交付文件路径无效',REPARSE_POINT:'不支持链接文件或重定向目录',SOURCE_CHANGED:'源文件在传输时发生变化',
  TASK_TIME_INVALID:'任务时间无效',ASSET_DUPLICATE:'素材路径重复',SUBMISSION_CONFLICT:'提交记录冲突',DRAFT_CLEANED:'草稿已清理',
  DRAFT_DELIVERY_REMOVED:'交件已移走',DRAFT_INDEX_MISSING:'剪映草稿索引缺失',DRAFT_MEDIA_CHANGED:'草稿素材已变化',
  DRAFT_MEDIA_MISSING:'草稿素材缺失',DRAFT_NOT_IMPORTED:'草稿尚未导入',DRAFT_NOT_READY:'草稿还没交好',DRAFT_SELECTION_CHANGED:'所选草稿已变化',
  EDIT_COPY_REQUIRED:'重交缺少所需文案',EDIT_LOCAL:'本机没有原交件记录',EDIT_REGISTER_WAIT:'等待登记重交',DIGITAL_QUEUE_WAIT:'等待剪辑队列',
  QUEUE_CONFIG_INVALID:'共享库配置无效',QUEUE_CONFIG_WRITE:'共享库配置写入失败',VIDEO_DELIVERY_FILE:'成片交付文件无效',
  VIDEO_DELIVERY_IDENTITY:'成片与任务身份不符',VIDEO_DELIVERY_HASH:'成片摘要校验失败',VIDEO_DELIVERY_SIZE:'成片大小不符',
  intro_missing:'开头素材缺失',disk_full:'发布盘空间不足',intro_splice_failed:'发布前拼接失败',EEXIST:'目标已存在且类型不符',
  DAILY_LIMIT:'超过当日详细日志额度，仅汇总次数', OK:'已完成', UNKNOWN:'此步骤未完成', TIMEOUT:'等待此步骤超时', INVALID_JSON:'文件格式无法解析',
  ENOENT:'找不到文件或目录', ENOTDIR:'目标不是目录', EACCES:'没有读取或写入权限', EPERM:'操作被系统拒绝',
  EBUSY:'文件正在被占用', ENOSPC:'磁盘空间不足', EDQUOT:'磁盘配额不足', EROFS:'目录只读', EIO:'磁盘读写失败',
  ECONNRESET:'连接中断', ECONNREFUSED:'连接被拒绝', ENETUNREACH:'网络不可达', ENOTFOUND:'找不到网络地址',
  ETIMEDOUT:'网络连接超时', EPIPE:'连接提前关闭', SQLITE_BUSY:'本地数据库正在写入',
  QUEUE_FAILED:'剪辑任务失败',QUEUE_RETURNED:'剪辑任务被退回',PUBLISH_FAILED:'发布步骤失败',PUBLISH_UNCERTAIN:'发布结果待核对',
  FILE_INVALID:'文件校验未通过',SUBMIT_STALLED:'原片传输长时间没有进展',LOCAL_DISK_FULL:'本地磁盘空间不足',
  LOCAL_FILE_ACCESS:'无法读写工作目录',PAGE_SCRIPT_ERROR:'页面操作失败',A2E_COMMAND_FAILED:'插件命令执行失败',
  A2E_COMMAND_TIMEOUT:'插件命令超时',A2E_DISCONNECTED:'插件连接中断',A2E_BUSY:'插件正在处理其他任务',
  A2E_UPDATE:'插件需要更新',A2E_PAGE_RECOVERY_EXHAUSTED:'页面恢复次数用尽',A2E_RESULT_UNREADABLE:'无法识别合成结果',
  A2E_CONNECT_TIMEOUT:'插件连接超时','account-busy':'账号忙','site-changed':'页面结构发生变化','page-not-ready':'页面尚未就绪',
  'login-required':'需要重新登录','verification-required':'页面要求验证','rate-not-free':'当前配音需要付费','voice-missing':'没有找到选定声音',
  'generation-failed':'生成失败','generation-stuck':'生成长时间没有进展','submission-unconfirmed':'无法确认生成请求是否送达',
  'recovery-unavailable':'无法恢复生成任务','download-failed':'下载失败','download-expired':'下载地址已失效',disconnected:'连接已断开',
  'download-guard':'下载文件未通过校验',space:'更新所需磁盘空间不足','cache-locked':'更新缓存被占用','cache-missing':'更新缓存已丢失',
  checksum:'安装包校验失败',timeout:'操作超时',network:'网络连接失败',manifest:'更新清单无效',other:'更新步骤失败'
};
export const uuidPattern=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const fileKeyPrefix=/^(?:[a-f0-9]{8}|(?:local|qihao|clone):[a-f0-9]{2}|make:[a-f0-9]{3}|digital:|publish:)$/i;
export const taskPattern=/^(?:[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})(?:\.\d{1,6})?$/i;
export const diagnosticLimits={
  batch:200,wire:48*1024,plain:192*1024,daily:2_000_000,cache:20_000_000,
  interval:300_000,earlyInterval:60_000,minute:60_000,tail:8,summaryInterval:3_600_000,summaryReserve:256*1024
} as const;
export const diagnosticDay=(at:number)=>Math.floor((at+8*3600000)/86400000);
const count=z.number().int().nonnegative();
export const healthSchema=z.object({
  updater:z.enum(['idle','checking','available','downloading','ready','installing','check-failed','download-failed','install-failed']),
  a2e:z.enum(['connected','disconnected','unknown']),hifly:z.enum(['connected','disconnected','unknown']),
  stuck:count.max(100000)
}).strict();
export type DeviceHealth=z.infer<typeof healthSchema>;
export const diagnosticSchema=z.object({
  id:z.string().regex(uuidPattern),at:count.max(8640000000000000),kind:z.enum(categories),stage:z.enum(stages),
  outcome:z.enum(['failure','timeout','problem','retry','success','summary']),code:z.string().max(64).refine(code=>Object.hasOwn(reasons,code)),
  causeCode:z.string().max(64).refine(code=>Object.hasOwn(reasons,code)).optional(),
  errorClass:z.enum(errorClasses).optional(),message:z.string().max(100),
  taskId:z.string().regex(taskPattern).optional(),videoId:z.string().regex(uuidPattern).optional(),
  fileKey8:z.string().regex(fileKeyPrefix).optional(),
  shareName:z.enum(['新好麦共享库','新好麦共享库_联测']).optional(),
  shareRoot:z.string().regex(/^(?:UNC|[A-Z]):[a-f0-9]{8}$/).optional(),
  ms:count.max(86400000).optional(),attempt:count.max(100000).optional(),nextAt:count.max(8640000000000000).optional(),
  occurrences:count.min(1).max(1_000_000_000).optional(),lastAt:count.max(8640000000000000).optional(),
  failureCount:count.max(1_000_000_000).optional()
}).strict().refine(r=>r.message===reasons[r.code]&&(r.lastAt===undefined||r.lastAt>=r.at)&&
  (r.failureCount===undefined||r.failureCount<=(r.occurrences??1))&&((r.code==='DAILY_LIMIT')===(r.outcome==='summary')));
export const diagnosticBatch=z.object({version:z.literal(1),records:z.array(diagnosticSchema).min(1).max(diagnosticLimits.batch)}).strict();
export type Diagnostic=z.infer<typeof diagnosticSchema>;
export const diagnosticMime='application/vnd.haomai.diagnostics+gzip';
