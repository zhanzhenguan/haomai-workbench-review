import type {DigitalHumanBridge} from "./digital-types";

// Prototype-only state lives in the fake bridge; never enabled for a real user.
import {DigitalHumanUiController} from "../../generated/DigitalHumanUiController";
export class MockDigitalBridge {
  readonly ui=new DigitalHumanUiController();
  private listeners=new Set<()=>void>();
  constructor(){this.ui.onChange=()=>{for(const fn of this.listeners)fn();};}
  subscribe(fn:()=>void){this.listeners.add(fn);return ()=>this.listeners.delete(fn);}
  scenario(label:string){const v=this.ui.renderVals();v.demos.find((d:any)=>d.label===label)?.go();this.ui.onChange();}
  async developerSettings(){return {initialMode:"long-form",longFormLimit:3000,ttsLimit:1000,maxSegments:16};}
  async getState(){return {demoState:this.ui.state,items:this.ui.state.items,hiflyAccounts:[],settings:{autoHandoff:this.ui.state.auto,preventSleep:true}};}
  async importDocument(){this.ui.setState({sheet:"import",imp:"list"});return {demo:true};}
  async updateScripts(){this.ui.setState({longDone:"keep"});}
  async setTalent(input:any){this.ui.setState({voiceOf:{...this.ui.state.voiceOf,[input.talent]:input.voice},speed:{...this.ui.state.speed,[input.talent]:String(input.speed||1)}});}
  async setTraffic(input:{itemId:string;traffic:boolean}){this.ui.patch(input.itemId,{traffic:input.traffic});}
  async start(){this.ui.renderVals().startAll();return {batchId:"demo"};}
  async retry(input:any){for(const id of input.itemIds)this.ui.patch(id,{st:"voice"});}
  async attachAudio(input:any){if(input.itemId)this.ui.patch(input.itemId,{st:"hifly"});return {attachedItemIds:[input.itemId],unmatched:[]};}
  async attachVideo(input:any){this.ui.patch(input.itemId,{st:"done",handed:this.ui.state.auto});}
  async remove(input:any){const ids=input.itemIds||this.ui.state.items.filter((i:any)=>i.batchId===input.batchId).map((i:any)=>i.id);this.ui.setState({items:this.ui.state.items.filter((i:any)=>!ids.includes(i.id))});return {removedItemIds:ids,skippedItemIds:[]};}
  async handToEditing(input:any){for(const id of input.itemIds)this.ui.patch(id,{handed:true,late:false});}
  async setAutoHandoff(on:boolean){this.ui.setState({auto:on});}async setPreventSleep(_on:boolean){}
  async installA2ePlugin(){this.ui.setState({howOpen:true});}async openA2e(){}async openHifly(){}async addHiflyAccount(){return {accountId:"demo-hifly"};}async useHiflyAccount(){this.ui.setState({card:"calm"});}async resumeHiflyAccount(){this.ui.setState({card:"calm"});}async refreshMaterials(){}
  async preview(input:any){return {url:this.ui.state.items.find((i:any)=>i.id===input.itemId)?.video||""};}async openFolder(){}async getStorage(){return {audioBytes:0};}async cleanupCompleted(){return {removed:[]};}async setFolder(){return null;}
}

// Isolated mock of the host DTO for exercising the production adapter.
export function trafficDigitalFixture(){
  const talent="样例达人",voice="voiceClone__RC_CASCADER_SPLIT__fixture",accountId="mock-hifly",now=Date.now();
  const document={id:"mock-import",name:"样例流量文案.docx",ignoredLines:[],scripts:["下班后散散步","周末去公园看看"].map((lead,i)=>({id:"script-"+i,talent,ordinal:i+1,lead,product:"样例产品",text:lead+"，今天分享一段日常。",included:true,issues:[]}))};
  type Item={id:string;batchId:string;script:typeof document.scripts[number];talent:string;traffic:boolean;status:string;label:string;message:string;hasVideo:boolean;updatedAt:number};
  const state={items:[] as Item[],batches:[] as {id:string;name:string;createdAt:number;traffic?:boolean}[],
    settings:{autoHandoff:true,preventSleep:true},a2e:{plugin:{paired:true},free:true,voices:[{id:voice,name:"样例声音"}]},
    talents:[{talent,voice}],preferredAccountId:accountId,
    hiflyAccounts:[{id:accountId,name:"隔离样例账号",status:"ready",materials:[{name:talent,materials:[{available:true}]}]}]};
  const calls:{method:string;input:unknown}[]=[],listeners=new Set<(event:{type:string})=>void>();
  const emit=()=>{for(const listener of listeners)listener({type:"digital_human_updated"});};
  const digitalHuman:Pick<DigitalHumanBridge,"getState"|"importDocument"|"updateScripts"|"start"|"setTraffic"|"setAutoHandoff"|"preview">={
    getState:async()=>structuredClone(state),importDocument:async()=>structuredClone(document),
    updateScripts:async({edits})=>{for(const {scriptId,...fields} of edits)Object.assign(document.scripts.find(s=>s.id===scriptId)!,fields);return structuredClone(document);},
    start:async input=>{
      calls.push({method:"start",input});const batchId="mock-batch";
      state.batches=[{id:batchId,name:document.name,createdAt:now,traffic:input.traffic}];
      state.items=document.scripts.filter(s=>input.scriptIds.includes(s.id)).map(script=>({id:"item-"+script.id,batchId,script,talent,traffic:input.trafficOverrides?.[script.id]??!!input.traffic,status:"queued",label:"排队",message:"排队",hasVideo:false,updatedAt:now}));
      emit();return {batchId};
    },
    setTraffic:async input=>{
      calls.push({method:"setTraffic",input});const item=state.items.find(i=>i.id===input.itemId)!;
      if(item.status==="handed")throw new Error("这篇已交出");item.traffic=input.traffic;emit();
    },
    setAutoHandoff:async on=>{calls.push({method:"setAutoHandoff",input:on});state.settings.autoHandoff=on;emit();},
    preview:async()=>({url:""}),
  };
  return {bridge:{digitalHuman,onEvent:(listener:(event:{type:string})=>void)=>{listeners.add(listener);return ()=>listeners.delete(listener);}},calls,
    finish:()=>{for(const item of state.items){const label=item.traffic?"已放进可以发":state.settings.autoHandoff?"已交给剪辑":"在文件夹里";Object.assign(item,{hasVideo:true,status:item.traffic||state.settings.autoHandoff?"handed":"folder",label,message:label});}emit();}};
}

// Offline host snapshots for the approved first-run guide. No external pages are opened.
export type FirstRunFixtureStage = "plugin" | "page" | "login" | "reading" | "ready" | "disabled" | "uninstalled" | "popup" | "empty" | "failed" | "legacy";
export function firstRunDigitalFixture(initial: FirstRunFixtureStage, withSince = true, canRefresh = true) {
  const keys = ["plugin", "page", "login", "voices"] as const;
  const voiceNames = ["安然1.0 [A2E]", "莎士比亚 [A2E]", "夜话频道2.0 [A2E]", "老周说 [A2E]", "晓晓 [A2E]"];
  const voices = voiceNames.map((name, i) => ({id:"fixture-voice-" + i, name}));
  const people = ["安然", "青禾", "夜话频道"];
  const images = ["anran", "qinghe", "luyuanzhou"];
  const numbers = [8, 4, 3];
  const accountId = "fixture-hifly";
  const state = {
    a2e: {} as import("./digital-first-run").A2eStatus,
    talents: people.map(talent => ({talent, voice:"", voiceName:"", avatarGroup:talent})),
    preferredAccountId:accountId, hiflyAccounts:[{id:accountId, status:"ready", name:"爆发 2 号", message:"能交",
      materials:people.map((name, i) => ({name, materials:Array.from({length:numbers[i]}, (_, n) => ({
        name:name + n, available:true, thumbnail:"/tests/fixtures/talent-style/media/av_" + images[i] + ".jpg",
      }))}))}],
    settings:{autoHandoff:true}, batches:[], items:[], hiflyTasks:[],
  };
  const listeners = new Set<(event: {type: string}) => void>();
  const calls: {method:string; input?: unknown}[] = [];
  const emit = () => { for (const fn of listeners) fn({type:"digital_human_updated"}); };
  const record = (method: string, input?: unknown) => {calls.push({method,input});};
  const stages = {
    plugin: ["plugin","doing","idle",3], page:["page","doing","waiting-page",2], login:["login","stuck","waiting-login",42],
    reading:["voices","doing","reading",2], ready:[null,"done","ok",0], disabled:["plugin","stuck","waiting-plugin",42],
    uninstalled:["plugin","stuck","waiting-plugin",0], popup:["page","stuck","waiting-human",65],
    empty:["voices","stuck","empty",0], failed:["voices","stuck","failed",130], legacy:[null,"done","ok",0],
  } as const;
  function set(stage: FirstRunFixtureStage, options: {catalog?: number; matched?: number[]; since?: boolean} = {}) {
    const [current, active, read, elapsed] = stages[stage];
    const count = options.catalog ?? (stage === "ready" || stage === "legacy" ? voices.length : stage === "reading" ? 3 : 0);
    const clock = (options.since ?? withSince) ? {since:Date.now() - elapsed * 1000} : {};
    const index = current === null ? keys.length : keys.findIndex(key => key === current);
    state.a2e = {plugin:{paired:stage !== "plugin" && stage !== "uninstalled"}, voices:voices.slice(0, count)};
    if (stage !== "legacy") {
      state.a2e.firstRun = {current, steps:keys.map((key, n) => ({key, state:n < index ? "done" : n === index ? active : "todo"})), ...clock};
      state.a2e.voiceRead = {state:read, count:stage === "ready" ? count : 0, at:Date.now(), attempt:stage === "failed" ? 3 : 1, reason:"",
        action:read === "waiting-login" || read === "waiting-human" ? "raiseA2e" : read === "waiting-plugin" ? "openExtensions" : read === "empty" || read === "failed" ? "retry" : null, ...clock};
    }
    const bound = options.matched ?? (stage === "ready" || stage === "legacy" ? [0,1,2] : []);
    state.talents.forEach((talent, i) => {talent.voice=bound.includes(i) ? voices[i].id : "";talent.voiceName=bound.includes(i) ? voices[i].name : "";});
    emit();
  }
  set(initial);
  const leads = ["晚上刷手机刷到眼睛发酸","姐妹们，三十五岁以后一定要补","你以为是胃不好，其实是肠道"];
  const products = ["诺特兰德叶黄素","诺特兰德骨胶原","诺特兰德益生菌"];
  function makeDocument(counts: number[]) {
    let ordinal = 0;
    return {id:"first-run-document", name:"10.27文案.docx", ignoredLines:[], scripts:people.flatMap((talent, i) =>
      Array.from({length:counts[i]}, () => ({id:"script-" + ++ordinal, ordinal, talent, product:products[i], lead:leads[i],
        text:leads[i] + "。", characters:[412,405,433][i], included:true, issues:[]})))};
  }
  let document = makeDocument([1,1,1]);
  const digitalHuman = {
    getState:async () => structuredClone(state), getStorage:async () => ({audioBytes:0}),
    openA2e:async () => record("openA2e"), installA2ePlugin:async () => record("installA2ePlugin"),
    ...(canRefresh ? {refreshVoices:async () => record("refreshVoices")} : {}),
    importDocument:async () => structuredClone(document),
    setTalent:async (input: {talent:string; voice:string}) => {
      record("setTalent", input);
      const talent=state.talents.find(t => t.talent === input.talent)!;
      Object.assign(talent, {voice:input.voice, voiceName:voices.find(v => v.id === input.voice)?.name});emit();
    },
    setAutoHandoff:async (on: boolean) => {state.settings.autoHandoff=on;emit();},
    start:async (input: unknown) => {record("start",input);return {batchId:"fixture-batch"};},
  };
  const identity = {userName:"叶知秋", groupName:"四组", clock:"14:52", dateText:"12月7日 周一",
    memberNav:["工作台","数字人","交给剪辑","发布","爆款"].map((label,i)=>({id:String(i),label,cls:i===1?"on":"",go:()=>{}}))};
  return {state, calls, set, emit, setDocument:(counts: number[]) => {document=makeDocument(counts);}, identity,
    bridge:{digitalHuman, onEvent:(fn:(event:{type:string})=>void) => {listeners.add(fn);return () => listeners.delete(fn);}}};
}
