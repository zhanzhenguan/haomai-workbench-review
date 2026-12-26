import type {FullVideoData} from './video-data.js';
// Numeric/detail consumers: Data.tsx, DataWatch.tsx and TalentBoard.tsx.
// Original copy is resolved by the rewrite endpoint, never read from this DTO.
function publicFilm(film:FullVideoData['films'][number]){
 const {copy,usual,sharesYesterday,previousPlays,delta,...row}=film;
 const extra:Record<string,any>={};
 for(const [key,value] of Object.entries(film.extra)){
  if(['favorites','fullPlayRate','avgPlayTimeSec','fastFlipRate','follows','sharesChat','sharesSns'].includes(key))extra[key]=value;
  if(key==='product'&&value&&Object.hasOwn(value,'title'))extra.product={title:value.title};
 }
 return {...row,extra};
}
/** Overview already shows only hits; opening a person/talent fetches that full
 * list through the existing navigation. Keep a small index for comment-selection
 * state and retain every ad/todo film needed without a second click/request.
 */
export function videoDataTransport(data:FullVideoData){
 const overview=!data.isMine&&!data.userId&&!data.talent;
 const referenced=new Set(data.todos.map(t=>t.filmId));
 const films=overview?data.films.filter(f=>f.label==='up'||referenced.has(f.id)||f.ad||f.adToday):data.films;
 return {...data,films:films.map(publicFilm),
  ...(overview?{selectionFilms:data.films.map(({id,accountId,externalId,videoId,commentSelectionOpen,title,coverUrl})=>({id,accountId,externalId,videoId,...(commentSelectionOpen===undefined?{}:{commentSelectionOpen}),title,coverUrl}))}:{}),
  filmMaxYesterdayPlays:Math.max(1,...data.films.map(f=>f.yesterdayPlays||0))};
}
