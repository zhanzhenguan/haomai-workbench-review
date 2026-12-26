export type Period = "day" | "week" | "month";
export type Kind = "ok" | "warn" | "bad";
export interface Metrics {
  sub: number;
  pub: number;
  make: number;
  ready: number;
  jy: number;
  rate: number;
  plays: number;
  queued?:number;
  returned?:number;
  awaitingImport?:number;
  awaitingReconcile?:number;
  stuck?:number;
  expired?:number;
  discarded?:number;
  publishedCohort?: number;
  eligibleCohort?: number;
  sources?:Record<'autoedit'|'talk'|'remix'|'dedup',{submitted:number;made:number;ready:number;published:number;discarded:number;plays:number}>;
}
export interface Film {
  displayName?: string;
  id: string;
  img: string;
  product: string;
  st: string;
  cls: string;
}
export interface Member extends Metrics {
  yesterdayPlays?: number|null;
  riseCount?: number;
  dataReadAt?: number|null;
  id: string;
  name: string;
  groupId: string;
  groupName: string;
  role: string;
  teamLead: boolean;
  teamLeadId: string | null;
  teamLeadName: string | null;
  status: "active" | "disabled";
  lastSeenAt: number | null;
  accounts: string[];
  kind: Kind;
  tag: string;
  msg: string;
  lastNudgeAt: number | null;
  films: Film[];
}
export interface Group extends Metrics {
  id: string;
  name: string;
  lead: string;
  ppl: number;
  online: number;
  kind: Kind;
  tag: string;
  stuck: number;
  members: Member[];
}
export interface Issue {
  key: string;
  fingerprint: string;
  kind: "bad" | "warn";
  title: string;
  sub: string;
  action: "member" | "group" | "old" | "idle" | "resolve" | "producer" | "returned" | "awaiting_reconcile" | "awaiting_receipt";
  jobId?:string;
  canUnblock?:boolean;
  canCancel?:boolean;
  details?:string;
  targetId?: string;
  groupId?: string;
  act: string;
  big: string;
  resolved: boolean;
}
export const queueNotice = (issue: Issue) => issue.action === 'awaiting_reconcile' || issue.action === 'awaiting_receipt';
export const actionableIssue = (issue: Issue) => issue.action !== 'returned' && !queueNotice(issue);
export interface Hot {
  traffic?: boolean;
  previewAvailable?: boolean;
  benchmarkId?: string;
  title?: string;
  displayName?: string;
  id: string;
  n: number;
  ownerId: string;
  groupId: string;
  group: string;
  img: string;
  video: string;
  product: string;
  account: string;
  person: string;
  shares: number;
  likes: number;
  plays: number;
  dur: string;
  when: string;
  open: string;
}
export interface PublishDay {planned:number;published:number;}
export interface PublishStanding extends PublishDay {id:string;name:string;}
export interface Dashboard {
  expiredVideos?:{id:string;userId:string;userName:string;title:string}[];
  teamPlays?:Record<string,number|null>;
  publishDay?:PublishDay&{rows:PublishStanding[];people?:PublishStanding[]};
  now: number;
  period: Period;
  start: number;
  end: number;
  groupName: string;
  members: Member[];
  groups: Group[];
  total: Metrics;
  issues: Issue[];
  hot: Hot[];
  hotThreshold: number;
  idle: { id: string; acc: string; group: string; who: string; days: string }[];
  remindIds: string[];
  series: {
    labels: string[];
    cap: string;
    groups: number[][];
    sub: number[];
    pub: number[];
    plays: number[];
    rate: number[];
  };
  stuck: number;
  online: number;
  people: number;
}

export type TeamDashboard = Pick<Dashboard, "now" | "period" | "start" | "end" | "groupName" | "members" | "total" | "issues" | "remindIds" | "people">;
