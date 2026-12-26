import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {migrations, openDatabase} from '../../src/server/db';

test('producer registrations upgrade a version 66 database once, at migration 76', () => {
  const root = mkdtempSync(join(tmpdir(), 'producer-registration-migration-'));
  const file = join(root, 'database.sqlite');
  const current = [...migrations];
  const history = (db: ReturnType<typeof openDatabase>) =>
    db.prepare('SELECT version,name,checksum,applied_at FROM schema_migrations ORDER BY version').all();
  try {
    migrations.splice(0, migrations.length, ...current.filter(migration => migration.version <= 66));
    const old = openDatabase(file);
    const before = history(old);
    assert.equal((before.at(-1) as {version: number}).version, 66);
    old.prepare("INSERT INTO settings VALUES('producer-migration-fixture','{}',1)").run();
    old.close();
    migrations.splice(0, migrations.length, ...current);

    const upgraded = openDatabase(file);
    const after = history(upgraded);
    assert.deepEqual(after.slice(0, before.length), before);
    const registration = after.find(migration => (migration as {version: number}).version === 76);
    assert.equal((registration as {name?: string} | undefined)?.name, 'producer_delivery_registration');
    assert.equal(upgraded.prepare('SELECT count(*) AS count FROM make_registrations').pluck().get(), 0);
    assert.equal(upgraded.prepare("SELECT value_json FROM settings WHERE key='producer-migration-fixture'").pluck().get(), '{}');
    assert.deepEqual(upgraded.pragma('foreign_key_check'), []);
    upgraded.close();

    const reopened = openDatabase(file);
    assert.deepEqual(history(reopened), after);
    reopened.close();
  } finally {
    migrations.splice(0, migrations.length, ...current);
    rmSync(root, {recursive: true, force: true});
  }
});
