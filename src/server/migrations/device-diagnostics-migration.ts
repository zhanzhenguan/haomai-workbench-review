// Migration 96 belongs to device-diagnostics.sqlite. The ledger does not open or back up these tables.
export const deviceDiagnosticsMigration={version:96,sql:`
CREATE TABLE device_health(client_id TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, health_json TEXT NOT NULL);
CREATE TABLE device_diagnostics(
  client_id TEXT NOT NULL,event_id TEXT NOT NULL,occurred_at INTEGER NOT NULL,kind TEXT NOT NULL,outcome TEXT NOT NULL,
  occurrences INTEGER NOT NULL,failure_count INTEGER NOT NULL,record_json TEXT NOT NULL,PRIMARY KEY(client_id,event_id)
);
CREATE INDEX device_diagnostics_age ON device_diagnostics(occurred_at);
CREATE INDEX device_diagnostics_timeline ON device_diagnostics(client_id,occurred_at DESC,event_id DESC);
CREATE INDEX device_diagnostics_kind ON device_diagnostics(client_id,kind,occurred_at DESC,event_id DESC);
CREATE TABLE device_diagnostic_usage(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL,bytes INTEGER NOT NULL,cleaned_day INTEGER NOT NULL);
INSERT INTO device_diagnostic_usage VALUES(1,0,0,-1);
CREATE TRIGGER device_diagnostic_add AFTER INSERT ON device_diagnostics BEGIN
  UPDATE device_diagnostic_usage SET rows=rows+1,bytes=bytes+length(CAST(NEW.record_json AS BLOB)) WHERE id=1;
END;
CREATE TRIGGER device_diagnostic_remove AFTER DELETE ON device_diagnostics BEGIN
  UPDATE device_diagnostic_usage SET rows=rows-1,bytes=bytes-length(CAST(OLD.record_json AS BLOB)) WHERE id=1;
END;
CREATE TABLE device_diagnostic_budget(device_id TEXT PRIMARY KEY,day INTEGER NOT NULL,bytes INTEGER NOT NULL);
`};
