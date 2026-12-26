import {benchmarkFestivals} from '../modules/benchmark/benchmark-seed.js';
const sqlString=(v:string)=>"'"+v.replaceAll("'","''")+"'";
export const benchmarkMigration={version:15,name:'benchmark_library_and_festivals',sql:`
CREATE TABLE benchmark_covers(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),filename TEXT NOT NULL UNIQUE,bytes INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE benchmarks(
 id TEXT PRIMARY KEY,platform TEXT NOT NULL CHECK(platform IN ('wechat','douyin','file')),dedup_key TEXT,share_url TEXT NOT NULL DEFAULT '',short_uri TEXT NOT NULL DEFAULT '',
 title TEXT NOT NULL,author TEXT NOT NULL DEFAULT '',duration REAL NOT NULL DEFAULT 0,cover_id TEXT REFERENCES benchmark_covers(id),text TEXT NOT NULL,
 category TEXT NOT NULL,category_source TEXT NOT NULL DEFAULT 'person',original_product TEXT NOT NULL DEFAULT '',why TEXT NOT NULL DEFAULT '',
 initial_stats TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(initial_stats)),current_stats TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(current_stats)),stats_at INTEGER,
 refresh_status TEXT NOT NULL DEFAULT 'once',refresh_at INTEGER,refresh_claim_at INTEGER,refresh_claim_device TEXT,
 first_user_id TEXT NOT NULL REFERENCES users(id),first_group_id TEXT REFERENCES groups(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 deleted_at INTEGER,deleted_by TEXT REFERENCES users(id),demo INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX benchmark_active_key ON benchmarks(dedup_key,demo) WHERE deleted_at IS NULL AND dedup_key IS NOT NULL;
CREATE INDEX benchmark_created ON benchmarks(created_at DESC,id);
CREATE TABLE benchmark_collectors(benchmark_id TEXT NOT NULL REFERENCES benchmarks(id),user_id TEXT NOT NULL REFERENCES users(id),group_id TEXT REFERENCES groups(id),created_at INTEGER NOT NULL,PRIMARY KEY(benchmark_id,user_id));
CREATE TABLE benchmark_assignments(id TEXT PRIMARY KEY,benchmark_id TEXT NOT NULL REFERENCES benchmarks(id),assignee_id TEXT NOT NULL REFERENCES users(id),actor_id TEXT NOT NULL REFERENCES users(id),note TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,removed_at INTEGER);
CREATE INDEX benchmark_assignee ON benchmark_assignments(assignee_id,removed_at,created_at DESC);
CREATE TABLE benchmark_videos(video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,benchmark_id TEXT NOT NULL REFERENCES benchmarks(id),conversation_id TEXT NOT NULL REFERENCES conversations(id),similarity REAL NOT NULL,matched_at INTEGER NOT NULL);
CREATE TABLE benchmark_hot_entries(video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,entered_at INTEGER NOT NULL);
ALTER TABLE conversations ADD COLUMN benchmark_id TEXT REFERENCES benchmarks(id);
ALTER TABLE conversations ADD COLUMN benchmark_first_generated_at INTEGER;
CREATE INDEX conversations_benchmark ON conversations(benchmark_id,benchmark_first_generated_at);
CREATE TABLE festivals(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,rule TEXT NOT NULL,lead INTEGER NOT NULL DEFAULT 7,remind INTEGER NOT NULL DEFAULT 1,theme TEXT NOT NULL DEFAULT '',products_json TEXT NOT NULL DEFAULT '[]',product_source TEXT NOT NULL DEFAULT 'seed',builtin INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,updated_by TEXT REFERENCES users(id),updated_at INTEGER NOT NULL DEFAULT 0);
${benchmarkFestivals.map((f,i)=>`INSERT INTO festivals(id,name,kind,rule,lead,remind,theme,products_json,sort_order) VALUES(${[f.id,f.name,f.kind,f.rule].map(sqlString)},${f.lead},${f.remind?1:0},${sqlString(f.theme)},${sqlString(JSON.stringify(f.products))},${i});`).join('\n')}
`};
