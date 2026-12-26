export interface ExportChoice {
  token: string;
  filename: string;
  candidates: {videoId: string; title: string}[];
}
export interface ExportRecognition {
  recognizedVideoIds: string[];
  choices: ExportChoice[];
  unmatched: string[];
}
export interface DraftImportProgress {
  videoId:string;
  stage:'preparing'|'copy'|'verify'|'rewrite'|'register'|'done'|'failed';
  completedBytes:number;
  totalBytes:number;
  elapsedMs:number;
  etaSeconds?:number;
  fromCache:boolean;
  message?:string;
}
export type WorkflowEvent = {type:'export_problem';videoId:string;message:string}| {type: 'export_candidates'; choices: ExportChoice[]}|{type:'draft_import';progress:DraftImportProgress};
