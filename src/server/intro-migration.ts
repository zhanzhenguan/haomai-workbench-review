import {mark} from './workspace-scopes-migration.js';

export const introMigration = {version:50,name:'company_intro_library',sql:`
CREATE TABLE intros (
 id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), uploaded_by TEXT NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, product TEXT NOT NULL DEFAULT '', product_guessed INTEGER NOT NULL DEFAULT 0, object_key TEXT NOT NULL UNIQUE, cover_key TEXT NOT NULL UNIQUE,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64), bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 2147483648),
 mime TEXT NOT NULL, duration_ms INTEGER NOT NULL CHECK(duration_ms>0), width INTEGER NOT NULL CHECK(width>0),height INTEGER NOT NULL CHECK(height>0),
 cover_bytes INTEGER NOT NULL,created_at INTEGER NOT NULL,ready_at INTEGER,deleted_by TEXT REFERENCES users(id),deleted_at INTEGER,purged_at INTEGER,
 demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX intros_group_active ON intros(demo,group_id,deleted_at,ready_at);
CREATE INDEX intros_cleanup ON intros(deleted_at,purged_at);
CREATE TABLE video_intros (video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,intro_id TEXT REFERENCES intros(id),updated_by TEXT NOT NULL REFERENCES users(id),updated_at INTEGER NOT NULL);
ALTER TABLE publish_items ADD COLUMN intro_id TEXT REFERENCES intros(id);
ALTER TABLE publish_items ADD COLUMN intro_error_code TEXT;
CREATE TABLE intro_uses (publication_id TEXT PRIMARY KEY,intro_id TEXT NOT NULL REFERENCES intros(id),account_id TEXT NOT NULL REFERENCES accounts(id),published_at INTEGER NOT NULL);
CREATE INDEX intro_uses_intro_account ON intro_uses(intro_id,account_id);
CREATE INDEX intro_uses_day ON intro_uses(published_at,intro_id);
`};

export const introTalentMigration = {version:56,name:'intro_talent_kind',sql:`
ALTER TABLE intros ADD COLUMN kind TEXT NOT NULL DEFAULT 'general' CHECK(kind IN ('general','talent'));
ALTER TABLE intros ADD COLUMN talent_id TEXT REFERENCES library_talents(id)
  CHECK((kind='general' AND talent_id IS NULL) OR (kind='talent' AND talent_id IS NOT NULL));
`};

export const introTalentGuessMigration = {version:57,name:'intro_talent_guess',sql:`
ALTER TABLE intros ADD COLUMN talent_guessed INTEGER NOT NULL DEFAULT 0
  CHECK(talent_guessed=0 OR (talent_guessed=1 AND kind='talent'));
`};

const demo=(row:string)=>mark('intro-library',`CAST(${row}.demo AS TEXT)`);
const person=(id:string)=>mark('intro-person',id);
const byVideo=(row:string)=>person(`(SELECT user_id FROM videos WHERE id=${row}.video_id)`);
const introInputs: {table:string; scope:(row:string)=>string; fields?:string[]; filter?:(row:string)=>string}[]=[
  {table:'intros',scope:demo,filter:r=>r+'.ready_at IS NOT NULL'},
  {table:'intro_uses',scope:r=>mark('intro-library',`(SELECT CAST(demo AS TEXT) FROM intros WHERE id=${r}.intro_id)`)},
  {table:'groups',scope:demo,fields:['id','demo','name']},
  {table:'users',scope:demo,fields:['id','demo','name','group_id']},
  {table:'accounts',scope:demo,fields:['id','demo','group_id','user_id','retired_at','talent_id']},
  {table:'account_users',scope:r=>person(r+'.user_id')},
  {table:'account_merges',scope:r=>mark('intro-library',`(SELECT CAST(demo AS TEXT) FROM accounts WHERE id=${r}.new_id)`)},
  {table:'library_talents',scope:demo,fields:['id','demo','name','default_outfit_id','deleted_at']},
  {table:'library_outfits',scope:r=>mark('intro-library',`(SELECT CAST(demo AS TEXT) FROM library_talents WHERE id=${r}.talent_id)`),
    fields:['id','talent_id','avatar_key','thumb_key','sort','deleted_at']},
  {table:'style_layers',scope:demo,fields:['demo','layer','layer_id','active_json']},
  {table:'source_files',scope:r=>person(r+'.user_id')+byVideo(r),fields:['video_id','user_id','filename','source_json']},
  {table:'make_jobs',scope:r=>person(r+'.user_id'),fields:['demo','user_id','talent_id','talent']},
  {table:'video_intros',scope:byVideo},
  {table:'publish_items',scope:byVideo,filter:r=>r+'.intro_error_code IS NOT NULL',
    fields:['video_id','intro_error_code','intro_id','result','message','updated_at']},
];
export const introWorkspaceMigration={version:64,name:'workspace_intro_revisions',sql:introInputs.flatMap(
  ({table,scope,fields,filter})=>['INSERT','UPDATE','DELETE'].map(op=>{
    const rows=op==='INSERT'?['NEW']:op==='DELETE'?['OLD']:['OLD','NEW'];
    const checks=[
      ...(filter?['('+rows.map(filter).join(' OR ')+')']:[]),
      ...(op==='UPDATE'&&fields?['('+fields.map(f=>`OLD.${f} IS NOT NEW.${f}`).join(' OR ')+')']:[]),
    ];
    return `CREATE TRIGGER workspace_intro_${table}_${op.toLowerCase()} AFTER ${op} ON ${table}
      ${checks.length?'WHEN '+checks.join(' AND '):''} BEGIN ${rows.map(scope).join('\n')} END;`;
  })
).join('\n')};
export const introIntegrityMigration={version:77,name:'intro_object_identity_and_confirmed_use',sql:`
ALTER TABLE intros ADD COLUMN object_etag TEXT;
ALTER TABLE intros ADD COLUMN object_version TEXT;
UPDATE intro_uses SET published_at=COALESCE(
  (SELECT p.published_at FROM publications p WHERE p.client_publication_id=intro_uses.publication_id AND p.result='published'),
  (SELECT p.published_at FROM publish_items p WHERE p.publication_id=intro_uses.publication_id AND p.result='published'),published_at);
DELETE FROM intro_uses
WHERE (EXISTS (SELECT 1 FROM publish_items p WHERE p.publication_id=intro_uses.publication_id)
    OR EXISTS (SELECT 1 FROM publications p WHERE p.client_publication_id=intro_uses.publication_id))
  AND NOT EXISTS (SELECT 1 FROM publish_items p WHERE p.publication_id=intro_uses.publication_id AND p.result='published')
  AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.client_publication_id=intro_uses.publication_id AND p.result='published');
CREATE TRIGGER workspace_intro_ready_evidence AFTER INSERT ON video_events
  WHEN NEW.type='ready' AND COALESCE(json_extract(NEW.payload_json,'$.data.draft'),0)=0
  BEGIN ${byVideo('NEW')} END;
`};
