export const digitalHumanMethods=["getState","importDocument","updateScripts","setTalent","start","retry","attachAudio","attachVideo","remove","handToEditing","setTraffic","setAutoHandoff","setPreventSleep","installA2ePlugin","openA2e","openHifly","addHiflyAccount","useHiflyAccount","resumeHiflyAccount","refreshMaterials","preview","openFolder","getStorage","cleanupCompleted","setFolder","developerSettings"] as const;
export type DigitalHumanMethod=typeof digitalHumanMethods[number];
export interface DigitalHumanBridge {
  getState():Promise<any>;
  importDocument(input?:{droppedFiles?:File[]}):Promise<any>;
  updateScripts(input:{importId:string;edits:{scriptId:string;talent?:string;product?:string;text?:string;included?:boolean;confirm?:boolean;splitAt?:number}[]}):Promise<any>;
  setTalent(input:{talent:string;spaceId?:string;accountId?:string;voice?:string;speed?:number;avatarGroup?:string;avatarMode?:"random"|"fixed";fixedAvatar?:string;excludedAvatars?:string[]}):Promise<any>;
  start(input:{importId:string;scriptIds:string[];traffic?:boolean;trafficOverrides?:Record<string,boolean>}):Promise<{batchId:string}>;
  retry(input:{itemIds:string[]}):Promise<void>;
  attachAudio(input:{itemId?:string;droppedFiles:File[];mappings?:{fileRef:string;itemId:string}[]}):Promise<any>;
  attachVideo(input:{itemId:string;droppedFiles:File[]}):Promise<void>;
  remove(input:{itemIds:string[]}|{batchId:string}):Promise<{removedItemIds:string[];skippedItemIds:string[]}>;
  handToEditing(input:{itemIds:string[]}):Promise<void>;
  setTraffic(input:{itemId:string;traffic:boolean}):Promise<void>;
  setAutoHandoff(on:boolean):Promise<void>;
  setPreventSleep(on:boolean):Promise<void>;
  installA2ePlugin():Promise<void>;openA2e():Promise<void>;refreshVoices?():Promise<unknown>;
  openHifly(input?:{accountId?:string;login?:boolean}):Promise<void>;addHiflyAccount():Promise<{accountId:string}>;useHiflyAccount(input:{accountId:string;acceptCurrentIdentity?:boolean}):Promise<void>;
  resumeHiflyAccount(input:{accountId:string}):Promise<void>;
  refreshMaterials(input?:{accountId?:string}):Promise<void>;
  preview(input:{itemId:string}):Promise<{url:string}>;openFolder(input?:{batchId?:string;itemId?:string}):Promise<void>;
  developerSettings(input:{action:"get"}|{action:"set";initialMode:"long-form"|"text-to-speech";longFormLimit:number;ttsLimit:number;maxSegments:number}):Promise<any>;
  getStorage():Promise<{audioBytes:number}>;cleanupCompleted():Promise<{removed:string[]}>;setFolder(input:{purpose:"output"|"plugin"}):Promise<{directory:string}|null>;
}
