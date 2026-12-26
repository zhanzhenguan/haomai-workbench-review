import type {LedgerDatabase} from '../../db.js';
import {resolveAccountId} from '../../auth/account-identity.js';
import {folderFileStem} from '../../../shared/workspace/folder-label.js';
import {filenameTalent} from '../../../shared/video-name.js';
import {fixedIntroEvidence,type IntroKind} from '../../../shared/intro.js';

type Talent = {id:string;name:string;alias:string|null;deleted_at:number|null};
type IntroOwner = {kind:IntroKind;talentId:string|null;talentName:string|null};

const normalize = (value:string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s*[‐‑‒–—﹘﹣－-]\s*/gu,'-');
const normalizeFilename = (value:string) => normalize(folderFileStem(value));

export function introTalentResolver(db:LedgerDatabase,demo:number){
  const talents = db.prepare(`SELECT t.id,t.name,t.deleted_at,json_extract(s.active_json,'$.talent') alias
    FROM library_talents t LEFT JOIN style_layers s ON s.demo=t.demo AND s.layer='talent' AND s.layer_id=t.id
    WHERE t.demo=?`).all(demo) as Talent[];
  const byId = new Map(talents.map(t=>[t.id,t]));

  const historical = db.prepare(`SELECT a.target_id id,json_extract(a.changes_json,'$.formerName') name
    FROM audit_logs a JOIN library_talents t ON t.id=a.target_id
    WHERE a.action='library_talent_update' AND t.demo=? AND json_type(a.changes_json,'$.formerName')='text'`).all(demo) as {id:string;name:string}[];
  const formerNames=new Map<string,string[]>();
  for(const row of historical){
    if(!formerNames.has(row.id))formerNames.set(row.id,[]);
    formerNames.get(row.id)!.push(row.name);
  }
  const names = talents.flatMap(t=>[...new Set([t.name,t.alias,...(formerNames.get(t.id)??[])].filter((n):n is string=>typeof n==='string').map(normalize).filter(Boolean))]
    .map(name=>({name,talent:t}))).sort((a,b)=>b.name.length-a.name.length);
  const source = db.prepare(`SELECT s.filename,
    json_extract(CASE WHEN json_valid(s.source_json) THEN s.source_json END,'$.talent') talent,
    json_extract(CASE WHEN json_valid(s.source_json) THEN s.source_json END,'$.talentId') talentId,
    m.talent_id makeTalentId,m.talent makeTalent
    FROM source_files s LEFT JOIN make_jobs m
      ON m.id=json_extract(CASE WHEN json_valid(s.source_json) THEN s.source_json END,'$.makeJobId')
      AND m.user_id=s.user_id AND m.demo=s.demo
    WHERE s.video_id=? AND s.demo=?`);
  const account = db.prepare('SELECT talent_id FROM accounts WHERE id=? AND demo=? AND retired_at IS NULL').pluck();
  const resolveName = (name:string) => {
    const matches=names.filter(n=>n.name===normalize(name));
    return matches.length===1?matches[0].talent:undefined;
  };
  const bestMatch = (matches:typeof names) => {
    const best=new Map(matches.filter(n=>n.name.length===matches[0]?.name.length).map(n=>[n.talent.id,n.talent]));
    return best.size===1?best.values().next().value:undefined;
  };
  const active = (talent:Talent|undefined) => talent?.deleted_at===null?talent.id:null;
  function identify(videoId:string){
    const film=source.get(videoId,demo) as {filename:string;talent:unknown;talentId:string|null;makeTalentId:string|null;makeTalent:string|null}|undefined;
    // A recorded but unrecognized performer cannot safely use the account's performer.
    if(film?.makeTalentId)return active(byId.get(film.makeTalentId));
    if(film?.talentId)return active(byId.get(film.talentId));
    if(typeof film?.talent==='string'&&film.talent.trim())return active(resolveName(film.talent));
    if(film?.makeTalent?.trim())return active(resolveName(film.makeTalent));
    const filename=normalizeFilename(film?.filename??'');
    const named=names.filter(n=>filename===n.name||filename.startsWith(n.name+'-'));
    if(named.length)return active(bestMatch(named));
    if(filenameTalent(film?.filename))return null;
    return undefined;
  }
  return {
    remember(videoId:string){
      const id=identify(videoId);
      if(id)db.prepare("UPDATE source_files SET source_json=json_set(source_json,'$.talentId',?) WHERE video_id=? AND demo=? AND json_extract(source_json,'$.talentId') IS NULL").run(id,videoId,demo);
    },
    forVideo(videoId:string,accountId:string|null){
      const identified=identify(videoId);
      if(identified!==undefined)return identified;
      const bound=accountId?account.get(resolveAccountId(db,accountId),demo) as string|null|undefined:null;
      return bound?active(byId.get(bound)):null;
    },
    guess(filename:string){
      const name=normalizeFilename(filename.replace(/\.[^.]+$/u,''));
      const match=bestMatch(names.filter(n=>name.includes(n.name)));
      return match?.deleted_at===null?{id:match.id,name:match.name}:null;
    },
  };
}

export function fixedIntroForVideo(db:LedgerDatabase,demo:number){
  const delivered=db.prepare(`SELECT json_extract(payload_json,'$.data.fixedIntro') evidence FROM video_events
    WHERE video_id=? AND demo=? AND type='ready' AND COALESCE(json_extract(payload_json,'$.data.draft'),0)=0
    ORDER BY occurred_at DESC,rowid DESC LIMIT 1`).pluck();
  const generated=db.prepare(`SELECT json_extract(m.result_json,'$.fixedIntro') FROM source_files s JOIN make_jobs m
    ON m.id=json_extract(s.source_json,'$.makeJobId') AND m.user_id=s.user_id AND m.demo=s.demo
    WHERE s.video_id=? AND s.demo=? AND m.status='completed' AND json_valid(m.result_json)`).pluck();
  return (videoId:string):boolean|undefined=>{
    const evidence=delivered.get(videoId,demo)??generated.get(videoId,demo);
    if(typeof evidence!=='string')return undefined;
    const parsed=fixedIntroEvidence.safeParse(JSON.parse(evidence));
    return parsed.data?.included;
  };
}

export const introAllowed = (intro:IntroOwner,talentId:string|null) =>
  intro.kind==='general'||(talentId!==null&&intro.talentId===talentId);

export function introTalentError(intro:IntroOwner,talentId:string|null){
  if(introAllowed(intro,talentId))return null;
  return `这个开头是${intro.talentName||'其他达人'}的专属开头，不能用在这条片子上`;
}
