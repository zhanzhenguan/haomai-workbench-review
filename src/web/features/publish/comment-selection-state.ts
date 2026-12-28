import type {CommentSelectionRow} from '../../../shared/publish/comment-selection';

export type SelectionFilm={id:string;accountId:string;externalId:string;videoId?:string|null;commentSelectionOpen?:boolean;title?:string;coverUrl?:string|null};
export function localSelection(film:SelectionFilm,rows:CommentSelectionRow[]){
  return rows.find(row=>!!row.accountId&&row.accountId===film.accountId&&!!row.externalId&&row.externalId===film.externalId)
    ??rows.find(row=>!!row.accountId&&row.accountId===film.accountId&&!!film.videoId&&row.videoId===film.videoId);
}
export function selectionForFilm(film:SelectionFilm,rows:CommentSelectionRow[]):CommentSelectionRow|undefined{
  if(film.commentSelectionOpen)return {publicationId:film.id,videoId:film.videoId||'',name:film.title||'',account:'',status:'opened'};
  return localSelection(film,rows);
}
export function selectionProblems(rows:CommentSelectionRow[],films:SelectionFilm[]){
  return rows.filter(row=>!!row.accountId&&(row.status==='waiting'&&row.reason==='login'||row.status==='failed'&&row.reason!=='unsupported'))
    .filter(row=>!films.some(film=>localSelection(film,[row])&&film.commentSelectionOpen));
}
