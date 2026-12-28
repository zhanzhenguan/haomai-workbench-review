import { fixtures } from "../../generated/MockFixtures";
import { api } from "../../lib/api";
import {dedupPacks, dedupPackForDecoration, type DedupPack, type MakeBridge, type MakeSource, type MakeVersion, type MakeProgress, type MakeResourceKind, type MakeResourceState, type MakeState} from "../../../shared/editing/make";

/** Demo-only bridge. Its paths are mock references and never name writable local files. */
export class MakeMock implements MakeBridge {
  readonly capabilities = {trafficDedup: 1, dedupPacks: 1} as const;
  private makeListeners = new Set<(event: MakeProgress) => void>();
  private makeVersions: MakeVersion[] = [];
  private makeDraft: MakeState["draft"] = {};
  private makeSources: MakeSource[] = fixtures.items.filter((item: any) => item.img && item.product).map((item: any, index: number) => ({
    fileKey: "make-mock:" + index, filename: item.product + "-原片" + (index + 1) + ".mp4", product: item.product, copy: item.script || "",
    duration: 62 + index * 2, img: item.img,
  }));
  private makeResource: MakeResourceState = {kind: "dedup", ready: !new URLSearchParams(location.search).has("makeFirst"), percent: 100, downloadedBytes: 0, downloadBytes: 0, message: "下好了，可以开始了"};
  private resources = new Map<MakeResourceKind,MakeResourceState>();
  private history = new Map<string,Map<string,number>>();
  private pairCounts = new Map<string,number>();
  private outputCounts=new Map<string,number>();
  private downloadFolderChoice={folderRef:"mock://发布/10.26",path:"mock://发布/10.26"};
  private pairSchemes = new Map<string,Set<string>>();
  private makeTimer?: ReturnType<typeof setTimeout>;
  private initialized = false;
  private registered = new Set<string>();
  private registering = new Map<string, Promise<void>>();
  protected makeChanged() {}
  private emitMake(row: MakeVersion) { for (const listener of this.makeListeners) listener({type: "version", versionId: row.id, jobId: row.jobId, status: row.status, percent: row.percent, message: row.message}); }
  private initMake() {
    if (this.initialized) return; this.initialized = true;
    this.makeDraft = {...this.makeDraft,dedup: {items: this.makeSources.slice(0, 2).map(source => ({fileKey: source.fileKey}))}};
    const primary=this.makeSources[0], secondary={...primary,fileKey:'make-mock:remix-b',filename:primary.product+'-另一条口播.mp4'}, supplement={...primary,fileKey:'make-mock:remix-b2',filename:primary.product+'-补充口播.mp4'};
    this.makeSources.push(secondary,supplement);this.makeDraft.remix={a:primary.fileKey,b:[secondary.fileKey]};
    if (!new URLSearchParams(location.search).has("makeFirst")) {
      for (let index = 0; index < 4; index++) {
        const source = this.makeSources[index % this.makeSources.length];
        this.makeVersions.push(this.newMakeVersion(source, crypto.randomUUID(), 1, index < 2 ? "done" : "queued", "dedup", String(index + 2)));
      }
      for (const [mode,status,b,version] of [['interleave','done',secondary,1],['fusion','done',supplement,1],['interleave','queued',secondary,2],['fusion','queued',supplement,2],['fusion','failed',supplement,2]] as const) {
        const row=this.newMakeVersion(primary,crypto.randomUUID(),version,status,mode,String(version));row.sources.push(b);row.opening=mode==='fusion'||version%2?'A':'B';
        if(status==='failed'){const messages:Record<string,string>={script:'这两条说的不是同一篇，换成“双文案融合”试试',silent:'第 2 条没有声音，换一条',plan:'这次没排出来，再点一次',missing:'有一条原片找不到了（被挪走或删了），重新放一条'};const reason=new URLSearchParams(location.search).get('makeReason')||'script';row.message=messages[reason]||messages.script;if(reason==='script'){row.mode='interleave';row.version=1;row.opening='B';}}
        this.makeVersions.push(row);
      }
      if (new URLSearchParams(location.search).has("makeReopen")) {
        this.makeVersions[2].redo = true; this.makeVersions[2].message = "上次没做完，马上重做";
      }
    }
    if(new URLSearchParams(location.search).has("makeReopen"))for(const row of this.makeVersions.filter(row=>row.status==="queued")){row.redo=true;row.message="上次没做完，排队从头重做";}
    this.pumpMake();
  }
  private newMakeVersion(source: MakeSource, jobId: string, version: number, status: MakeVersion["status"], mode: MakeVersion["mode"], decoration: string): MakeVersion {
    if (mode === "dedup" && decoration) {
      const used = this.history.get(source.fileKey) ?? new Map();
      used.set(decoration, (used.get(decoration) ?? 0) + 1);
      this.history.set(source.fileKey, used);
    }
    const outputNumber=mode==='dedup'?undefined:(this.outputCounts.get(source.fileKey)||0)+1;if(outputNumber)this.outputCounts.set(source.fileKey,outputNumber);
    const id = crypto.randomUUID(); return {id, jobId,outputNumber, fileKey: "make-mock-output:" + id, line: mode === "dedup" ? "dedup" : "remix", mode,
      sources: [source], version, decoration, status, percent: status === "done" ? 100 : 0, message: status === "done" ? "好了" : "排队，马上开始", createdAt: Date.now() + version,
      product: source.product, copy: source.copy, cover: source.img, duration: source.duration,
      outputPath: "mock://成品/"+(mode==='dedup'?'去重':'混剪')+"/"+source.product+(mode==='dedup'?'-去重'+decoration:'-混剪-'+outputNumber)+".mp4"};
  }
  private pumpMake() {
    if (this.makeTimer || new URLSearchParams(location.search).has("makePause")) return;
    const row = this.makeVersions.find(row => ["queued", "listening", "planning", "rendering"].includes(row.status)); if (!row) return;
    this.makeTimer = setTimeout(() => {
      this.makeTimer = undefined;
      if (!this.makeVersions.includes(row)) {this.pumpMake(); return;}
      row.percent = Math.min(100, row.percent + 20); row.status = row.percent === 100 ? "done" : row.mode==='dedup'?'rendering':row.percent===20?'listening':row.mode==='fusion'&&row.percent===40?'planning':'rendering';
      row.message = row.status === "done" ? "好了" : row.status==='listening'?'正在做 · 听写':row.status==='planning'?'正在做 · 排句':'正在做 · 出片';
      if (row.status === "done") {row.completedAt = Date.now(); void this.registerMade(row);}
      this.emitMake(row); this.pumpMake();
    }, 450);
  }
  private registerMade(row: MakeVersion): Promise<void> {
    if (this.registered.has(row.id)) return Promise.resolve();
    if (!this.registering.has(row.id)) this.registering.set(row.id, this.registerMadeOnce(row).finally(() => this.registering.delete(row.id)));
    return this.registering.get(row.id)!;
  }
  private async registerMadeOnce(row: MakeVersion) {
    try {
      const reply = await api("/workspace/files", {method: "POST", body: {origin: "folder", files: [{
        fileKey: row.fileKey, filename: row.product + (row.line==='dedup'?"-去重"+row.decoration:"-混剪-"+row.outputNumber) + ".mp4",
        ...(row.traffic ? {traffic: true} : {product: row.product}), copy: row.copy, duration: row.duration,
      }]}});
      const item = reply.workspace.items.find((item: any) => item.fileKey === row.fileKey); if (!item) return;
      row.videoId = item.id;
      row.info = {mode: row.mode, version: row.version, decoration: row.decoration, opening: row.mode === "dedup" ? null : row.version % 2 ? "A" : "B", durationSeconds: row.duration!, encoder: "演示", listeningSeconds: 0, renderingSeconds: 0, totalSeconds: 0, cpu: "演示", gpu: "演示"};
      await api("/workspace/mock-events", {method: "POST", body: {events: [{client_event_id: crypto.randomUUID(), occurred_at: Date.now(), video_id: item.id, type: "ready", data: {line: row.line, parentVideoIds: [], makeInfo: row.info}}]}});
      this.registered.add(row.id);
      this.makeChanged(); this.emitMake(row);
    } catch { /* An offline demo does not claim a server receipt. */ }
  }
  async makeFolderSelection(input: {purpose: string}) {
    this.initMake();
    if (input.purpose === "download") return {name: "发布", path: "mock://发布/10.26", folderRef:this.downloadFolderChoice.folderRef,files: [], skipped: []};
    return {name: "演示原片", path: "mock://原片", files: this.makeSources.slice(0, input.purpose === "dedup" ? 3 : 2).map(source => ({...source, folderRef: "mock://原片"})), skipped: []};
  }
  async makeResources({kind}: {kind: MakeResourceKind}) {
    this.initMake();
    const total = kind === "dedupcdef" ? 1756567 : Number((await fetch('/demo/make-resources-'+kind+'.json').then(response => response.json())).downloadBytes);
    if (!Number.isSafeInteger(total) || total <= 0) throw new Error("要用的东西清单还没放好，找管理员");
    let resource = {...(this.resources.get(kind)||this.makeResource),kind,downloadBytes:total};if(resource.ready)resource.downloadedBytes=total;this.resources.set(kind,resource);
    if (!resource.ready) for (let percent = 0; percent <= 100; percent += 20) {
      await new Promise(resolve => setTimeout(resolve, 250));
      resource = {kind, ready: percent === 100, percent, downloadBytes: total, downloadedBytes: Math.round(total * percent / 100), message: percent === 100 ? "下好了，可以开始了" : "正在下要用的东西"};this.resources.set(kind,resource);
      for (const listener of this.makeListeners) listener({type: "resource", status: percent === 100 ? "done" : "queued", percent, kind, message: resource.message, downloadBytes: total, downloadedBytes: resource.downloadedBytes});
    }
    return resource;
  }
  async makeState() {
    // Reading the workbench's saved selection must not start demo making jobs.
    const makePage=/^\/workspace\/(remix|dedup)\/?$/.test(location.pathname)||['remix','dedup'].includes(new URLSearchParams(location.search).get('make')||'');
    if(this.initialized||makePage)this.initMake();
    await Promise.all(this.makeVersions.filter(row => row.status === "done").map(row => this.registerMade(row)));
    const versions = structuredClone(this.makeVersions).map((row, index) => ({...row, ahead: this.makeVersions.slice(0,index).filter(row=>["queued","listening","rendering"].includes(row.status)).length}));
    return {versions:versions.map(row=>({...row,added:this.makeDraft.publish?.videoIds.includes(row.videoId||'')})), sources: this.makeSources, draft: this.makeDraft, resources: [...this.resources.values()],downloadFolder:this.downloadFolderChoice,retention:{publishedDays:7,unpublishedDays:14,warningDays:3},restored:new URLSearchParams(location.search).has('makeReopen')};
  }
  async makeSaveDraft(input: MakeState["draft"]) {this.makeDraft = {...this.makeDraft,...structuredClone(input)};}
  onMakeProgress(handler: (event: MakeProgress) => void) {this.makeListeners.add(handler); return () => {this.makeListeners.delete(handler);};}
  private decorations(fileKey: string, pack: DedupPack, count: number, exclude?: string|null) {
    const used = this.history.get(fileKey);
    return dedupPacks[pack].schemes
      .filter(scheme => scheme !== exclude)
      .map(scheme => ({scheme, uses: used?.get(scheme) ?? 0, draw: Math.random()}))
      .sort((a, b) => a.uses - b.uses || a.draw - b.draw)
      .slice(0, count)
      .map(({scheme}) => scheme);
  }
  async dedupStart({items, copies, traffic, pack = "oct7"}: Parameters<MakeBridge["dedupStart"]>[0]) {
    this.initMake(); if (!(this.resources.get(dedupPacks[pack].kind)||this.makeResource).ready) throw new Error("等要用的东西下好再开始");
    if (items.length > 20 || !items.length || copies < 1 || copies > 3) throw new Error("一次最多20条，每条1到3份");
    const jobId = crypto.randomUUID(), versionIds: string[] = [];
    for (const item of items) {
      const source = this.makeSources.find(source => source.fileKey === item.fileKey); if (!source) throw new Error("有一条原片找不到了，重新放一条");
      const used = this.makeVersions.filter(row => row.line==='dedup'&&row.sources[0].fileKey === item.fileKey);
      const pool = this.decorations(item.fileKey, pack, copies);
      for (let index = 0; index < copies; index++) {
        const row = this.newMakeVersion(source, jobId, used.length + index + 1, "queued", "dedup", pool[index]);
        if (traffic) row.traffic = true;
        this.makeVersions.push(row);versionIds.push(row.id);
      }
    }
    this.makeDraft.dedup = {items: []}; this.pumpMake(); return {jobId, versionIds};
  }
  async remixStart(input: Parameters<MakeBridge["remixStart"]>[0]) {
    this.initMake();const source = this.makeSources.find(source => source.fileKey === input.a.fileKey); if (!source) throw new Error("先放两条原片");
    if (input.b.some(b => b.fileKey === input.a.fileKey)) throw new Error("A、B不能是同一条");
    if(!input.b.length||input.mode==='interleave'&&input.b.length!==1||input.b.length>5)throw new Error('同文案交错只放一条 B，融合最多 5 条 B');
    const pairs=input.b.map(item=>{const b=this.makeSources.find(source=>source.fileKey===item.fileKey);if(!b)throw new Error('有一条原片找不到了，重新放一条');
      const keys=[source.fileKey,b.fileKey],key=input.mode+':'+(input.mode==='interleave'?[...keys].sort():keys).join('|');
      const existing=this.makeVersions.filter(row=>row.mode===input.mode&&row.sources.length===2&&(row.sources[0].fileKey===source.fileKey&&row.sources[1].fileKey===b.fileKey||input.mode==='interleave'&&row.sources[0].fileKey===b.fileKey&&row.sources[1].fileKey===source.fileKey));
      const last=Math.max(this.pairCounts.get(key)||0,...existing.map(row=>row.version));
      if(existing.length>=3)throw new Error('这两条现在已有 3 版，停下或删掉一版再做');const count=input.mode==='interleave'?Math.min(input.versions,3-existing.length):1;return{b,key,last,count};});
    const pool:string[]=[],reserved=new Set<string>();if(input.dedup)for(const pair of pairs){const used=new Set([...(this.pairSchemes.get(pair.key)||[]),...this.makeVersions.filter(row=>row.mode===input.mode&&row.sources[0]?.fileKey===source.fileKey&&row.sources[1]?.fileKey===pair.b.fileKey).map(row=>row.decoration).filter(Boolean)]);const available=['1','2','3','4','5','6','7','8','9'].filter(value=>!used.has(value)&&!reserved.has(value));if(available.length<pair.count)throw new Error('这几版还没用过的装饰不够了，分开做一下');for(const value of available.slice(0,pair.count)){reserved.add(value);pool.push(value);}}
    const jobId = crypto.randomUUID(), versionIds:string[] = [];let index=0;
    for (const pair of pairs) for(let copy=1;copy<=pair.count;copy++) {
      const row = this.newMakeVersion(source, jobId, pair.last+copy, "queued", input.mode, input.dedup?pool[index]:'');if(!input.dedup)row.decoration=null;
      row.sources.push(pair.b);row.opening=input.mode==='fusion'||row.version%2?'A':'B';this.makeVersions.push(row);versionIds.push(row.id);this.pairCounts.set(pair.key,row.version);if(row.decoration){const used=this.pairSchemes.get(pair.key)||new Set<string>();used.add(row.decoration);this.pairSchemes.set(pair.key,used);}index++;
    }
    this.pumpMake(); return {jobId, versionIds};
  }
  async makeAgain({versionId,dedup}: {versionId: string;dedup?:boolean}) {
    const previous = this.makeVersions.find(row => row.id === versionId); if (!previous) throw new Error("这版已经不在了");
    if(previous.status==='failed'){previous.status='queued';previous.percent=0;previous.message='排队，再试一次';previous.redo=true;this.pumpMake();return{jobId:previous.jobId,versionIds:[previous.id]};}
    if (previous.line === "remix") return this.remixStart({mode: previous.mode as "interleave" | "fusion", a: previous.sources[0], b: previous.sources.slice(1), versions: 1, dedup: dedup??!!previous.decoration});
    const source = previous.sources[0];
    const [scheme] = this.decorations(source.fileKey, dedupPackForDecoration(previous.decoration), 1, previous.decoration);
    this.makeVersions = this.makeVersions.filter(row => row.id !== previous.id);
    const row = this.newMakeVersion(source, crypto.randomUUID(), previous.version, "queued", "dedup", scheme);
    if (previous.traffic) row.traffic = true;
    this.makeVersions.push(row);this.pumpMake();return {jobId: row.jobId, versionIds: [row.id]};
  }
  async makeCancel({jobId,versionId}: {jobId: string;versionId?:string}) {this.makeVersions = this.makeVersions.filter(row => row.jobId !== jobId || !!versionId&&row.id!==versionId || row.status === "done");}
  async makeDelete({versionId}: {versionId: string}) {const row = this.makeVersions.find(row => row.id === versionId);this.makeVersions = this.makeVersions.filter(row => row.id !== versionId);if (row?.videoId) await api("/workspace/mock-events", {method: "POST", body: {events: [{client_event_id: crypto.randomUUID(), occurred_at: Date.now(), video_id: row.videoId, type: "discarded", data: {}}]}});return {deletedMB: 12};}
  async makeCleanup(): Promise<{deleted:number;deletedMB:number}>{return {deleted:0,deletedMB:0};}
  async makeDownload({versionIds, folderRef}: {versionIds: string[]; folderRef?: string}) {
    const result = [];for (const id of versionIds) {const row = this.makeVersions.find(row => row.id === id && row.status === "done");if (!row) throw new Error("等这版做好再下载");row.downloadedTo = (folderRef || "mock://成品/10.26") + "/" + row.product + "-" + (row.line === "dedup" ? "去重" : "混剪") + "-" + row.version;result.push({versionId: id, path: row.downloadedTo});}return result;
  }
  async makePreview({versionId}: {versionId: string}) {const row = this.makeVersions.find(row => row.id === versionId);if (!row) throw new Error("这版已经不在了");return {url: "/demo/视频/t14.mp4", lines: row.line === "dedup" ? [] : row.copy.split(/[。！？]/).filter(Boolean).slice(0, 8).map((text, index) => ({source: (index % 2 ? "B" : "A") as "A" | "B", text, start: index * 3}))};}
}
