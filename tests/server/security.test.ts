import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../src/server/app';
import {openDatabase} from '../../src/server/db';
import {createSession,hashPassword} from '../../src/server/auth/auth';
import {readConfig} from '../../src/server/infra/config';
import {WEB_CSP_NONCE_PLACEHOLDER} from '../../src/shared/web-build';
import {CSP_REPORT_PATH} from '../../src/server/web-csp';

test('security: production rejects demo accounts and their existing web/device sessions',async()=>{
 const db=openDatabase(':memory:'),at=Date.now();
 const config=readConfig({SESSION_SECRET:randomUUID()+randomUUID(),NODE_ENV:'production',PUBLIC_ORIGIN:'https://security.fixture.invalid',DATA_DIR:process.env.HAOMAI_TEST_OUTPUT_ROOT});
 const syntheticPassword=randomUUID(),hash=await hashPassword(syntheticPassword);
 const real=randomUUID(),demo=randomUUID();
 for(const [uid,phone,flag] of [[real,'13800000000',0],[demo,'13800000001',1]] as const)
  db.prepare("INSERT INTO users(id,name,phone,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES(?,'security fixture',?,'admin',?,0,?,?,?)").run(uid,phone,hash,flag,at,at);
 const app=await buildApp({db,config,now:()=>at,staticFiles:false});
 try{
  for(const kind of ['web','token'] as const){
   const session=createSession(db,config,demo,kind,at,'demo-fixture');
   const headers=kind==='web'?{cookie:'haomai_session='+session.token}:{authorization:'Bearer '+session.token,'x-device-id':'demo-fixture'};
   const result=await app.inject({url:'/api/admin/users',headers});
   assert.equal(result.statusCode,401,'demo '+kind+' must not enumerate real users');
   const login=await app.inject({method:'POST',url:kind==='web'?'/api/auth/login':'/api/auth/token/login',headers:{'x-haomai-request':'web'},payload:{phone:'13800000001',password:syntheticPassword,deviceId:'demo-fixture'}});
   assert.equal(login.statusCode,401,'demo '+kind+' must not receive a new session');
  }
  const realSession=createSession(db,config,real,'token',at,'real-fixture');
  assert.equal((await app.inject({url:'/api/admin/users',headers:{authorization:'Bearer '+realSession.token,'x-device-id':'real-fixture'}})).statusCode,200);
 }finally{await app.close();db.close();}
});

const cspOrigin = 'https://security.fixture.invalid';

test('strict CSP stays report-only and pairs a fresh nonce with each HTML response', async () => {
  const env = { SESSION_SECRET: randomUUID() + randomUUID(), NODE_ENV: 'production', PUBLIC_ORIGIN: cspOrigin };
  const root = await mkdtemp(join(tmpdir(), 'haomai-csp-'));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets', 'index-1234abcd.js'), 'export {};');
  await writeFile(join(root, 'index.html'), `<meta property="csp-nonce" nonce="${WEB_CSP_NONCE_PLACEHOLDER}"><script type="module" nonce="${WEB_CSP_NONCE_PLACEHOLDER}" src="/assets/index-1234abcd.js"></script>`);
  const db = openDatabase(':memory:');
  try {
    for (const mode of [undefined, 'enforce']) {
      const app = await buildApp({ db, config: readConfig({ ...env, CSP_MODE: mode }), webRoot: root });
      try {
        const nonces = new Set<string>();
        for (const url of ['/', '/index.html', '/%69ndex.html', '/workspace/data', '/library/products']) {
          const page = await app.inject({ url });
          assert.equal(page.statusCode, 200, url);
          assert.match(String(page.headers['content-security-policy']), /(?:^|;)script-src 'self'(?:;|$)/);
          assert.equal(page.headers['cache-control'], 'no-store');
          assert.equal(page.headers['x-frame-options'], 'SAMEORIGIN');
          assert.equal(page.headers['referrer-policy'], 'no-referrer');
          const policy = String(page.headers['content-security-policy-report-only']);
          const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/]+)'/.exec(policy)?.[1];
          assert.ok(nonce);
          assert.match(policy, /script-src-attr 'none'/);
          assert.match(policy, /connect-src 'self';/);
          assert.match(policy, /report-uri \/api\/security\/csp-report$/);
          assert.ok(!policy.includes('upgrade-insecure-requests'));
          assert.equal(page.body.split(`nonce="${nonce}"`).length, 3);
          assert.ok(!page.body.includes(WEB_CSP_NONCE_PLACEHOLDER));
          nonces.add(nonce);
        }
        assert.equal(nonces.size, 5);
        const asset = await app.inject({ url: '/assets/index-1234abcd.js' });
        assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.equal((await app.inject({ url: '/assets/previous.js' })).statusCode, 404);
      } finally { await app.close(); }
    }
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('CSP report intake accepts browser MIME without a session, limits requests and logs only source and type', async () => {
  const db = openDatabase(':memory:');
  const config = readConfig({ SESSION_SECRET: randomUUID() + randomUUID(), PUBLIC_ORIGIN: cspOrigin });
  const app = await buildApp({ db, config, staticFiles: false });
  const info = mock.method(app.log, 'info', () => {});
  const body = { 'csp-report': {
    'document-uri': cspOrigin + '/workspace?private=discard',
    'blocked-uri': 'https://media.fixture.invalid/private?signature=discard',
    'effective-directive': 'img-src', 'source-file': cspOrigin + '/assets/main.js',
    'script-sample': 'discard', 'original-policy': 'discard',
  } };
  const report = (payload = JSON.stringify(body), origin = cspOrigin, mime = 'application/csp-report') => app.inject({
    method: 'POST', url: CSP_REPORT_PATH, headers: { origin, 'content-type': mime }, payload,
  });
  const violations = () => info.mock.calls.filter(call => call.arguments[1] === 'CSP violation').map(call => call.arguments[0]);
  try {
    assert.equal((await report()).statusCode, 204);
    assert.deepEqual(violations(), [{ source: 'https://media.fixture.invalid', type: 'img-src' }]);
    assert.equal((await report(JSON.stringify(body), 'https://other.fixture.invalid')).statusCode, 403);
    assert.equal((await report(JSON.stringify(body), cspOrigin, 'application/json')).statusCode, 415);
    assert.equal((await report('{')).statusCode, 400);
    assert.equal((await report('x'.repeat(9 * 1024))).statusCode, 413);
    assert.equal((await report(JSON.stringify({ 'csp-report': { ...body['csp-report'], 'document-uri': 'https://other.fixture.invalid/' } }))).statusCode, 204);
    assert.equal(violations().length, 1);
    const more = await Promise.all(Array.from({ length: 30 }, () => report('{}')));
    assert.ok(more.some(response => response.statusCode === 429));
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/logout' })).json().code, 'REQUEST_HEADER_REQUIRED');
  } finally { info.mock.restore(); await app.close(); db.close(); }
});
