export const editingAgentCommandKinds = [
  'fetch_diag',
  'reply_hub',
  'repair_codex_approval',
  'clear_outbox_deadletter',
  'unlock_upgrade',
] as const;
export type EditingAgentCommandKind = (typeof editingAgentCommandKinds)[number];

export const editingAgentCommandStatuses = [
  'pending',
  'delivered',
  'done',
  'failed',
  'expired',
] as const;
export type EditingAgentCommandStatus = (typeof editingAgentCommandStatuses)[number];

export const editingAgentAutomationStatuses = [
  'ACTIVE',
  'PAUSED',
  'MISSING',
  'UNKNOWN',
] as const;
export type EditingAgentAutomationStatus = (typeof editingAgentAutomationStatuses)[number];

export const editingAgentAlertKinds = [
  'agent_offline',
  'share_unreachable',
  'rogue_pack_detected',
  'codex_quota_exhausted',
  'codex_approval_blocked',
  'codex_http_error',
  'pack_disk_low',
  'outbox_dead_letter',
  'upgrade_stuck',
] as const;
export type EditingAgentAlertKind = (typeof editingAgentAlertKinds)[number];

export const EDITING_AGENT_OFFLINE_AFTER_MS = 3 * 60_000;
export const EDITING_AGENT_COMMAND_TTL_MS = 24 * 60 * 60_000;
export const EDITING_AGENT_PACK_DISK_LOW_BYTES = 10 * 1024 ** 3;
export const EDITING_AGENT_HEARTBEAT_DISK_MIN_BYTES = 512 * 1024 ** 2;

export type AgentShareProbe = {
  path: string;
  reachable: boolean;
  latencyMs?: number | null;
  error?: string | null;
};

export type AgentRoguePack = {
  path: string;
  version?: string | null;
  reason?: string | null;
};

export type AgentCodexHubAutomation = {
  status: EditingAgentAutomationStatus;
  id?: string | null;
  threadId?: string | null;
  lastActivityAt?: string | null;
};

export type AgentCodexWindow = {
  name: string;
  automationStatus: EditingAgentAutomationStatus;
  automationId?: string | null;
  threadId?: string | null;
  lastSessionActivityAt?: string | null;
  checkpointBusy?: boolean | null;
  checkpointTaskId?: string | null;
  checkpointStage?: string | null;
  checkpointUpdatedAt?: string | null;
  lastIssue?: string | null;
};

export type AgentUnansweredQuestion = {
  window: string;
  since?: string | null;
  excerpt?: string | null;
};

export type AgentHubTodo = {
  at?: string | null;
  tag?: string | null;
  line: string;
};

export type AgentActiveClaim = {
  window: string;
  taskId?: string | null;
  title?: string | null;
  claimedAt?: string | null;
  idleMinutes?: number | null;
};

export type AgentHeartbeatSnapshot = {
  schemaVersion: 1;
  agentVersion: string;
  machineId: string;
  hostName: string;
  at: string;
  uptimeSeconds?: number | null;
  packRoot?: string | null;
  appVersion?: string | null;
  resVersions?: {
    v5?: string | null;
    render?: string | null;
    ocr?: string | null;
    asr?: string | null;
  } | null;
  disks?: {
    packFreeBytes?: number | null;
    systemFreeBytes?: number | null;
  } | null;
  share?: {
    queueRoots: AgentShareProbe[];
    hubDir?: AgentShareProbe | null;
  } | null;
  haomaiHost?: {
    running?: boolean | null;
    pidCount?: number | null;
    outboxPendingLines?: number | null;
    outboxDeadLetterLines?: number | null;
    lastDeadLetterReason?: string | null;
    lastSentAt?: string | null;
    controlPaused?: boolean | null;
    controlSource?: string | null;
    controlReason?: string | null;
    upgradeStuckMinutes?: number | null;
  } | null;
  roguePacks: AgentRoguePack[];
  codex?: {
    processRunning?: boolean | null;
    approvalConfigured?: boolean | null;
    missingApprovalTools: string[];
    quotaUsedPercent?: number | null;
    quotaExhausted?: boolean | null;
    recentHttpErrors: number;
    recentApprovalDenied: number;
    lastErrorSnippet?: string | null;
    hubAutomation?: AgentCodexHubAutomation | null;
    windows: AgentCodexWindow[];
  } | null;
  hub?: {
    working?: boolean | null;
    stoppedWindows: string[];
    unansweredQuestions: AgentUnansweredQuestion[];
    recentTodos: AgentHubTodo[];
    lastFeedbackAt?: string | null;
  } | null;
  queue?: {
    queued: number;
    held: number;
    deliveredToday?: number | null;
    returnedToday?: number | null;
    oldestQueuedMinutes?: number | null;
    activeClaims: AgentActiveClaim[];
    scanError?: string | null;
  } | null;
};

export type EditingAgentMachineOverview = {
  machineId: string;
  hostName: string;
  agentVersion: string;
  receivedAt: string;
  reportedAt: string;
  online: boolean;
  offlineMinutes: number;
  snapshot: AgentHeartbeatSnapshot;
};

export type EditingAgentGroupOverview = {
  keyCount: number;
  machines: EditingAgentMachineOverview[];
  onlineCount: number;
  latestReceivedAt: string | null;
  pendingCommands: number;
};

export type EditingAgentKeyItem = {
  id: string;
  label: string;
  tokenPrefix: string;
  createdAt: string;
  createdBy: string;
  revokedAt: string | null;
  revokedBy: string | null;
  lastSeenAt: string | null;
};

export type EditingAgentKeyCreated = {
  id: string;
  label: string;
  token: string;
  tokenPrefix: string;
  createdAt: string;
  group: { id: string; name: string };
  serverOrigin: string;
};

export type EditingAgentCommandItem = {
  id: string;
  groupId: string;
  machineId: string | null;
  kind: EditingAgentCommandKind;
  payload: Record<string, unknown>;
  status: EditingAgentCommandStatus;
  createdAt: string;
  createdBy: string;
  deliveredAt: string | null;
  completedAt: string | null;
  result: Record<string, unknown> | null;
  errorText: string | null;
};
