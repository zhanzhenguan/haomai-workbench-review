// Shared schema for the two Qihao additions, reserved as one migration.
export const qihaoAdditionsMigration={version:78,name:'qihao_preview_quality_and_made_reports',sql:`
CREATE TABLE qihao_preview_quality (
 benchmark_id TEXT NOT NULL REFERENCES benchmarks(id) ON DELETE CASCADE,
 object_key TEXT NOT NULL,
 width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 8192),
 height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 8192),
 video_kbps INTEGER NOT NULL CHECK(video_kbps > 0),
 PRIMARY KEY(benchmark_id,object_key)
);
CREATE TABLE qihao_made_reports (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 report_id TEXT NOT NULL,
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 received_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,report_id)
);
`};
