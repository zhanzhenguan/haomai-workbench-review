// Telemetry vocabulary is code-owned. Never derive a name from DOM text, URLs,
// request bodies, bridge arguments, account names, or Error.message/stack.
export const PERF_BOUNDS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 8000, 13000, 20000, 30000, 60000, 120000, 300000] as const;
export const PERF_PAGES = ['app-open', 'workbench', 'digital', 'submit', 'remix', 'dedup', 'publish', 'hot', 'data', 'extract', 'team', 'admin-overview', 'admin-hot', 'admin-people', 'admin-settings', 'admin-perf', 'leader-overview', 'leader-hot', 'login', 'other-page'] as const;
export const PERF_ACTIONS = ['collect', 'copy', 'workbench-primary', 'other-button', 'nav-workbench', 'nav-digital', 'nav-submit', 'nav-remix', 'nav-dedup', 'nav-publish', 'nav-hot', 'nav-data', 'nav-extract', 'nav-team', 'nav-overview', 'nav-people', 'nav-settings', 'nav-perf', 'submit', 'publish-start', 'publish-pause', 'publish-resume', 'publish-stop', 'read-data', 'read-retry', 'import-drafts', 'generate', 'save', 'download', 'choose-folder', 'preview', 'preview-renew', 'extract-start', 'extract-retry', 'extract-save', 'digital-start', 'digital-retry', 'make-again', 'make-cancel', 'delete', 'login', 'logout', 'perf-range', 'perf-table', 'perf-toggle'] as const;
export const PERF_BRIDGES = ['activity.get', 'appearance.get', 'appearance.set', 'library.get', 'library.choose', 'library.clear', 'publishControl', 'editing.status', 'editing.withdraw', 'editing.duplicates', 'recoverUnstarted', 'getDevice', 'getSession', 'setSession', 'clearSession', 'selectFolder', 'submit', 'bindVideos', 'importDrafts', 'exports.identify', 'exports.choose', 'exports.pending', 'downloadVideo', 'publish', 'readPublishedRecords', 'reopenLogin', 'scanDone', 'renameFolders', 'extractHot', 'extractVerify', 'makeResources', 'dedupStart', 'remixStart', 'makeAgain', 'makeCancel', 'makeDelete', 'makeCleanup', 'makeState', 'makeSaveDraft', 'makeDownload', 'makePreview', 'drafts.list', 'drafts.clean', 'ai.complete', 'ai.models', 'ai.test', 'videoData.getState', 'videoData.read', 'videoData.openLogin', 'commentSelection.getState', 'commentSelection.retry', 'commentSelection.scan', 'benchmark.prepare', 'benchmark.save', 'benchmark.download', 'benchmark.local', 'benchmark.background', 'benchmark.open', 'extract.start', 'extract.list', 'extract.retry', 'extract.retranscribe', 'extract.verify', 'extract.remove', 'extract.openFolder', 'extract.getFolder', 'extract.chooseFolder', 'extract.exportDocument', 'extract.saveVideos', 'digitalHuman.getState', 'digitalHuman.importDocument', 'digitalHuman.updateScripts', 'digitalHuman.setTalent', 'digitalHuman.start', 'digitalHuman.retry', 'digitalHuman.attachAudio', 'digitalHuman.attachVideo', 'digitalHuman.remove', 'digitalHuman.handToEditing', 'digitalHuman.setTraffic', 'digitalHuman.setAutoHandoff', 'digitalHuman.setPreventSleep', 'digitalHuman.installA2ePlugin', 'digitalHuman.openA2e', 'digitalHuman.openHifly', 'digitalHuman.addHiflyAccount', 'digitalHuman.useHiflyAccount', 'digitalHuman.resumeHiflyAccount', 'digitalHuman.refreshMaterials', 'digitalHuman.preview', 'digitalHuman.openFolder', 'digitalHuman.developerSettings', 'digitalHuman.getStorage', 'digitalHuman.cleanupCompleted', 'digitalHuman.setFolder'] as const;
// Read-only state queries. Their results describe content (a pending `failed` list,
// a last run's `status: 'failed'`, a library `error`), not whether the call worked,
// so for these only a rejected promise or a throw counts as a failed call.
export const PERF_QUERY_BRIDGES = ['activity.get', 'appearance.get', 'library.get', 'editing.status', 'editing.duplicates', 'getDevice', 'getSession', 'exports.pending', 'readPublishedRecords', 'makeState', 'drafts.list', 'ai.models', 'videoData.getState', 'commentSelection.getState', 'extract.list', 'extract.getFolder', 'digitalHuman.getState', 'digitalHuman.getStorage'] as const satisfies readonly (typeof PERF_BRIDGES)[number][];
type Operation = (typeof PERF_BRIDGES)[number] | (typeof PERF_ACTIONS)[number];
// Dialogs and scans include human time. Keep their counts and failures only.
export const PERF_WAIT_OPERATIONS = ['selectFolder', 'choose-folder', 'library.choose', 'exports.choose', 'reopenLogin', 'scanDone', 'videoData.openLogin', 'commentSelection.scan', 'extract.chooseFolder', 'extract.verify', 'extractVerify', 'digitalHuman.importDocument', 'digitalHuman.attachAudio', 'digitalHuman.attachVideo', 'digitalHuman.setFolder', 'digitalHuman.addHiflyAccount', 'digitalHuman.resumeHiflyAccount', 'digitalHuman.developerSettings'] as const satisfies readonly Operation[];
export const PERF_LONG_OPERATIONS = ['submit', 'importDrafts', 'import-drafts', 'publish', 'publish-start', 'generate', 'download', 'downloadVideo', 'videoData.read', 'read-data', 'read-retry', 'ai.complete', 'ai.test', 'extractHot', 'extract.start', 'extract.retry', 'extract.retranscribe', 'extract.saveVideos', 'extract.exportDocument', 'extract-start', 'extract-retry', 'extract-save', 'benchmark.prepare', 'benchmark.save', 'benchmark.download', 'benchmark.background', 'makeResources', 'remixStart', 'dedupStart', 'makeAgain', 'make-again', 'makeSaveDraft', 'makeDownload', 'digitalHuman.start', 'digitalHuman.retry', 'digitalHuman.handToEditing', 'digitalHuman.refreshMaterials', 'digitalHuman.installA2ePlugin', 'digital-start', 'digital-retry'] as const satisfies readonly Operation[];
export const PERF_MAX_MS = 600000;
export const perfWait = (kind:string, name:string) => ['action','bridge'].includes(kind) && (PERF_WAIT_OPERATIONS as readonly string[]).includes(name);
export const perfLong = (kind:string, name:string) => ['action','bridge'].includes(kind) && (PERF_LONG_OPERATIONS as readonly string[]).includes(name);
export const PERF_LABELS: Record<string, string> = { 'app-open': '第一次打开好麦', workbench: '工作台', digital: '数字人', submit: '交给剪辑', remix: '混剪', dedup: '去重', publish: '发布', hot: '爆款榜', data: '视频数据', extract: '视频提取', team: '我的小组', 'admin-overview': '管理员总览', 'admin-hot': '公司爆款', 'admin-people': '人员', 'admin-settings': '设置', 'admin-perf': '体验', 'leader-overview': '组长总览', 'leader-hot': '小组爆款', 'other-page': '其他页面', 'other-button': '其他按钮', 'publish-start': '开始发布', 'read-data': '拿数据', 'read-retry': '再拿一次', 'import-drafts': '导入剪映', generate: '生成', save: '保存', download: '下载', 'choose-folder': '选择文件夹', preview: '看片', 'preview-renew': '重取看片', 'extract-start': '开始提取', 'digital-start': '生成数字人', 'make-again': '再做一条', login: '登录', logout: '退出登录' };
export type PerfClass = 'page' | 'action' | 'jank' | 'api' | 'bridge' | 'error' | 'server' | 'host' | 'stall';
export type Histogram = [
    number,
    number
][];
export type Split = {
    server: number;
    road: number;
    local: number;
};
export interface PerfRow extends Split {
    minute: number;
    kind: PerfClass;
    name: string;
    page: string;
    status: string;
    method: string;
    count: number;
    total: number;
    max: number;
    hist: Histogram;
    bytes: number;
    last: number;
    file?: string;
    line?: number;
}
export interface PerfDetail extends Split {
    at: number;
    kind: 'page' | 'action' | 'api';
    name: string;
    page: string;
    status: string;
    method: string;
    ms: number;
}
export interface PerfBatch {
    id: string;
    deviceId: string;
    clientVersion: string;
    webVersion: string;
    connection: {
        rtt: number | null;
        downlink: number | null;
        effectiveType: string;
    };
    rows: PerfRow[];
    details: PerfDetail[];
}
export function addHistogram(hist: Histogram, ms: number, count = 1) { const i = PERF_BOUNDS.findIndex(b => ms <= b), bucket = i < 0 ? PERF_BOUNDS.length : i; const row = hist.find(x => x[0] === bucket); if (row)
    row[1] += count;
else
    hist.push([bucket, count]); }
export function percentile(hist: Histogram, p: number) { const sorted = [...hist].sort((a, b) => a[0] - b[0]), wanted = Math.max(1, Math.ceil(sorted.reduce((s, x) => s + x[1], 0) * p)); let n = 0; for (const [i, c] of sorted) {
    n += c;
    if (n >= wanted)
        return PERF_BOUNDS[i] ?? 300000;
} return 0; }
export function unionMs(intervals: readonly (readonly [
    number,
    number
])[], start = -Infinity, end = Infinity) { const rows = intervals.map(([a, b]) => [Math.max(start, a), Math.min(end, b)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]); let sum = 0, to = -Infinity; for (const [a, b] of rows) {
    sum += Math.max(0, b - Math.max(a, to));
    to = Math.max(to, b);
} return sum; }
export interface RequestInterval {
    start: number;
    end: number;
    server: number;
    headersAt: number;
}
export function splitTime(start: number, end: number, requests: readonly RequestInterval[]): Split {
    // Browser clocks cannot locate server work precisely. Approximate it as the
    // final Server-Timing duration before response headers; clamp to that request.
    // Clip both unions to the page/action, so parallel requests never double count.
    const request = unionMs(requests.map(r => [r.start, r.end]), start, end);
    const server = unionMs(requests.map(r => [Math.max(r.start, r.headersAt - r.server), Math.min(r.end, r.headersAt)]), start, end);
    return { server, road: Math.max(0, request - server), local: Math.max(0, end - start - request) };
}
export function serverTiming(value: string | null) { const n = Number(/(?:^|,)\s*app\s*;\s*dur=([\d.]+)/i.exec(value || '')?.[1] || 0); return Number.isFinite(n) ? Math.max(0, n) : 0; }
export function safeVersion(value: unknown) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) ? value : 'unknown'; }
export function safeDevice(value: unknown) { return typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value) ? value : 'unknown'; }
export function perfMethod(value: string) { const method = value.toUpperCase(); return ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method) ? method : ''; }
