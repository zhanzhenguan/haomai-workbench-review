import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {getUser} from '../../src/server/auth/auth';
import {readConfig} from '../../src/server/infra/config';
import {openDatabase} from '../../src/server/db';
import {readStaffWorkspace} from '../../src/server/modules/staff/staff-workspace';
import {appendWorkspaceEvent, getWorkspace} from '../../src/server/modules/workspace/workspace-workspace';
import {groupPublishDates} from '../../src/web/lib/publish-dates';
import {reviewedDates,publishReviewDates} from '../../src/web/features/publish/review-dates';
import {
  WorkspaceFilterCache, clearWorkspaceSelection, emptyWorkspaceFilter, filteredWorkspaceDates,
  readWorkspaceFilter, saveWorkspaceFilter, unassignedTalentId, workspaceSource,
} from '../../src/web/features/publish/workspace-filter';

test('工作台按 fileKey、制作线和文件夹标记识别来源，流量与来源独立', () => {
  const base = {id: 'film', st: 'pub', fromFolder: true, traffic: true};
  assert.equal(workspaceSource({...base, fileKey: 'digital:a', line: 'dedup'}), 'digital');
  assert.equal(workspaceSource({...base, fileKey: 'make:a', line: 'dedup'}), 'dedup');
  assert.equal(workspaceSource({...base, line: 'remix'}), 'remix');
  assert.equal(workspaceSource({...base, fileKey: 'make:a'}), 'clone');
  assert.equal(workspaceSource(base), 'folder');
  assert.equal(workspaceSource({...base, fromFolder: false}), 'edit');
});

test('各页签跟着筛，大小写、产品品类、同名号和日期夹各按匹配项计算', () => {
  const today = Date.parse('2026-11-18T12:00:00+08:00');
  const rows = [
    {id: 'a', st: 'pub', accountId: 'one', file: 'Demo-title', product: '甲牌骨胶原', line: 'dedup', traffic: true, submittedAt: today},
    {id: 'b', st: 'pub', accountId: 'two', product: '乙牌骨胶原', fromFolder: true, submittedAt: today - 86400000},
    {id: 'c', st: 'jy', accountId: 'one', product: '甲牌骨胶原'},
    {id: 'd', st: 'make', accountId: 'one', product: '甲牌骨胶原'},
    {id: 'e', st: 'done', accountId: 'one', product: '甲牌骨胶原', submittedAt: today},
    {id: 'f', st: 'make', editingQueueState: 'queued', accountId: 'one', product: '甲牌骨胶原'},
  ];
  const data = {
    accounts: [
      {id: 'one', name: '日常号', talentId: 't1', talentName: '安然'},
      {id: 'two', name: '日常号', talentId: 't2', talentName: '青禾'},
      {id: 'unused', name: '没人发片的号', talentId: 't3', talentName: '另一人'},
    ],
    categories: [{name: '骨胶原', products: ['甲牌骨胶原', '乙牌骨胶原']}],
  };
  const cache = new WorkspaceFilterCache(), labels = new Map<string, string>(), trafficTitles = new Map<string, string>();
  const productFilter = {...emptyWorkspaceFilter, product: '骨胶原'};
  const product = cache.read(rows, labels, trafficTitles, data, productFilter);
  assert.strictEqual(cache.read(rows, labels, trafficTitles, data, productFilter), product);
  assert.deepEqual([...product.tabs.pub.ids], ['a', 'b']);
  assert.deepEqual(product.tabs.pub.sources, {all: 2, edit: 0, digital: 0, dedup: 1, remix: 0, clone: 0, folder: 1});
  assert.equal(product.tabs.pub.traffic, 1);
  assert.deepEqual(product.tabs.pub.talents.map(t => t.name), ['安然', '青禾']);
  assert.deepEqual(cache.suggest('pub', '骨胶').map(s => [s.kind, s.name, s.count]), [
    ['title', '片名里有“骨胶”', 0], ['product', '骨胶原', 2],
  ]);
  const account = cache.read(rows, labels, trafficTitles, data, {...productFilter, account: 'one', talent: 't1'});
  assert.deepEqual(Object.values(account.tabs).map(tab => [...tab.ids]), [['a'], [], ['c'], ['d'], ['e']]);
  assert.deepEqual(filteredWorkspaceDates(groupPublishDates(rows, today), account.tabs.pub.ids, rows).map(date =>
    [date.key, date.ids, date.pendingIds]), [
    ['2026-11-18', ['a'], ['a']], ['2026-11-17', [], []],
  ]);
  const reviewed = cache.read(rows, labels, trafficTitles, data, productFilter,new Set(['a']));
  assert.deepEqual([...reviewed.tabs.pub.ids],['b']);
  assert.deepEqual([...reviewed.tabs.reviewed.ids],['a']);
  const text = cache.read(rows, labels, trafficTitles, data, {...emptyWorkspaceFilter, query: 'DEMO'});
  assert.deepEqual([...text.tabs.pub.ids], ['a']);
  const edited = rows.map(row => row.id === 'a' ? {...row, file: 'other-title'} : row);
  assert.equal(cache.read(edited, labels, trafficTitles, data, {...emptyWorkspaceFilter, query: 'DEMO'}).tabs.pub.ids.size, 0);
});

test('已审按北京时间分组，审完的交件日不再占可以发日期夹',()=>{
  const now=Date.parse('2026-11-20T01:00:00+08:00'), yesterday=now-86400000;
  const items=[
    {id:'today',st:'pub',submittedAt:yesterday},
    {id:'yesterday',st:'pub',submittedAt:yesterday},
    {id:'ready',st:'pub',submittedAt:now},
  ];
  const reviewed=new Map([['today',Date.parse('2026-11-19T16:01:00Z')],['yesterday',Date.parse('2026-11-19T15:59:00Z')]]);
  const dates=reviewedDates(items.slice(0,2),now,id=>reviewed.get(id),id=>id==='today');
  assert.deepEqual(dates.map(({key,week,ids,pendingIds})=>[key,week,ids,pendingIds]),[
    ['2026-11-20','今天审的',['today'],[]],['2026-11-19','昨天审的',['yesterday'],['yesterday']],
  ]);
  const ready=publishReviewDates(items,new Set(reviewed.keys()),now,undefined);
  assert.deepEqual(ready.map(({key,ids,status})=>[key,ids,status.text]),[['2026-11-20',['ready'],'1 条没审']]);
});

test('清空所有勾选，只替换被勾的行', () => {
  const unchanged = {id: 'b', st: 'jy', sel: false};
  const rows = [{id: 'a', st: 'pub', sel: true}, unchanged, {id: 'c', st: 'jy', sel: true}];
  const cleared = clearWorkspaceSelection(rows);
  assert.deepEqual(cleared.map(row => row.sel), [false, false, false]);
  assert.equal(rows[0].sel, true);
  assert.strictEqual(cleared[1], unchanged);
  assert.strictEqual(clearWorkspaceSelection(cleared), cleared);
});

test('本机按用户记住筛选，清除、旧格式和存储异常都可继续工作', () => {
  const storage = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }});
  try {
    const filter = {query: '骨胶', source: 'digital' as const, traffic: true, talent: 't', account: 'a', product: '骨胶原'};
    saveWorkspaceFilter('one', filter);
    assert.deepEqual(readWorkspaceFilter('one'), filter);
    assert.deepEqual(readWorkspaceFilter('two'), emptyWorkspaceFilter);
    saveWorkspaceFilter('one', emptyWorkspaceFilter);
    assert.equal(storage.size, 0);
    storage.set('haomai.workspace-filter.v1:one', '{坏数据');
    assert.deepEqual(readWorkspaceFilter('one'), emptyWorkspaceFilter);
    storage.set('haomai.workspace-filter.v1:one', '{"source":"constructor","query":4}');
    assert.deepEqual(readWorkspaceFilter('one'), emptyWorkspaceFilter);
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, get: () => {throw Error('disabled');}});
    assert.deepEqual(readWorkspaceFilter('one'), emptyWorkspaceFilter);
    assert.doesNotThrow(() => saveWorkspaceFilter('one', filter));
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('未选号视频按 item.talentId 计入达人与搜索提示，无达人项归入未分达人且总计守恒', () => {
  const rows = [
    {id: 'a1', st: 'pub', accountId: 'acc-w', talentId: 't-wei', fromFolder: true, file: '1.mp4', product: '流量视频'},
    {id: 'd1', st: 'pub', talentId: 't-wei', fileKey: 'digital:1', file: 'AI小威-产品A.mp4', product: '产品A'},
    {id: 'd2', st: 'pub', talentId: 't-xia', fileKey: 'digital:2', file: 'AI小禾-产品A.mp4', product: '产品A'},
    {id: 'd3', st: 'pub', talentId: 'name:阮棠', fileKey: 'digital:3', file: '阮棠-产品B.mp4', product: '产品B'},
    {id: 'u1', st: 'pub', fromFolder: true, file: '未命名.mp4', product: '产品B'},
    {id: 'j1', st: 'jy', talentId: 't-xia', fileKey: 'digital:4', file: 'AI小禾-剪映.mp4', product: '产品A'},
  ];
  const data = {
    accounts: [
      {id: 'acc-w', name: '懂车小陆生活号', talentId: 't-wei', talentName: 'AI小威', avatar: '/avatar/wei.jpg'},
    ],
    talents: [
      {id: 't-wei', name: 'AI小威', avatar: '/avatar/wei-orig.jpg'},
      {id: 't-xia', name: '小禾', avatar: '/avatar/xia.jpg'},
      {id: 'name:阮棠', name: '阮棠'},
    ],
    categories: [],
  };
  const cache = new WorkspaceFilterCache(), labels = new Map<string, string>(), trafficTitles = new Map<string, string>();
  const all = cache.read(rows, labels, trafficTitles, data, emptyWorkspaceFilter);
  assert.equal(all.tabs.pub.sources.all, 5);
  assert.deepEqual(all.tabs.pub.talents.map(t => [t.id, t.name, t.count, t.avatar]), [
    ['t-wei', 'AI小威', 2, '/avatar/wei.jpg'],
    ['t-xia', '小禾', 1, '/avatar/xia.jpg'],
    ['name:阮棠', '阮棠', 1, ''],
    [unassignedTalentId, '未分达人', 1, ''],
  ]);
  assert.equal(all.tabs.pub.talents.reduce((sum, t) => sum + t.count, 0), all.tabs.pub.sources.all);
  // 剪映里没有未分达人项，不展示多余的「未分达人 0」胶囊
  assert.deepEqual(all.tabs.jy.talents.map(t => [t.name, t.count]), [
    ['AI小威', 0], ['小禾', 1], ['阮棠', 0],
  ]);

  // 选中达人后包含未选号片，同时展开该达人下已有号的二级筛选
  const pickWei = cache.read(rows, labels, trafficTitles, data, {...emptyWorkspaceFilter, talent: 't-wei'});
  assert.deepEqual([...pickWei.tabs.pub.ids], ['a1', 'd1']);
  assert.deepEqual(pickWei.tabs.pub.talents.find(t => t.id === 't-wei')?.accounts, [
    {id: 'acc-w', name: '懂车小陆生活号', count: 1},
  ]);

  // 选中数字人来源时，未分达人清零且自动隐去
  const onlyDigital = cache.read(rows, labels, trafficTitles, data, {...emptyWorkspaceFilter, source: 'digital'});
  assert.equal(onlyDigital.tabs.pub.talents.some(t => t.id === unassignedTalentId), false);

  // 选中未分达人只筛出无达人片，且切到无未分达人的页签时仍保留选中胶囊便于取消
  const pickUnassigned = cache.read(rows, labels, trafficTitles, data, {...emptyWorkspaceFilter, talent: unassignedTalentId});
  assert.deepEqual([...pickUnassigned.tabs.pub.ids], ['u1']);
  assert.equal(pickUnassigned.description, '未分达人');
  assert.deepEqual(pickUnassigned.tabs.jy.talents.at(-1), {
    id: unassignedTalentId, name: '未分达人', avatar: '', count: 0, accounts: [],
  });

  // 搜索框与提示能搜到未选号片子的达人
  assert.deepEqual(cache.suggest('pub', '小禾').filter(s => s.kind === 'talent'), [
    {kind: 'talent', id: 't-xia', name: '小禾', avatar: '/avatar/xia.jpg', count: 1},
  ]);
  const searchXia = cache.read(rows, labels, trafficTitles, data, {...emptyWorkspaceFilter, query: '小禾'});
  assert.deepEqual([...searchXia.tabs.pub.ids], ['d2']);

  // 全员只有无达人片（没有任何真实达人）时不显示多余的未分达人行
  const onlyUntagged = cache.read([{id: 'u1', st: 'pub', fromFolder: true, file: '1.mp4'}], labels, trafficTitles, {accounts: [], categories: []}, emptyWorkspaceFilter);
  assert.deepEqual(onlyUntagged.tabs.pub.talents, []);
});

test('服务端工作台与只读员工工作台都能从 source_json、别名、曾用名、软删达人与文件名前缀补全达人', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-filter-talent-'));
  const db = openDatabase(join(dir, 'ledger.sqlite'));
  const now = Date.UTC(2026, 11, 10, 8, 0, 0);
  try {
    const config = readConfig({
      DATA_DIR: dir,
      SESSION_SECRET: randomBytes(32).toString('hex'),
      VIDEO_COS_BUCKET: 'bucket-12345',
      VIDEO_COS_REGION: 'ap-guangzhou',
      VIDEO_COS_SECRET_ID: 'id',
      VIDEO_COS_SECRET_KEY: 'key',
      VIDEO_CDN_ORIGIN: 'https://video.example.com',
      VIDEO_CDN_SIGN_KEY: 'cdnkey',
    });
    const uid = randomUUID();
    db.prepare(`INSERT INTO users(id,name,phone,group_id,role,demo,password_hash,must_change_password,created_at,updated_at)
      VALUES(?, '测试同事', '13800139999', 'g1', 'member', 0, '', 0, ?, ?)`).run(uid, now, now);
    const user = getUser(db, uid)!;

    const tXia = randomUUID(), tWei = randomUUID(), tOld = randomUUID(), tUnused = randomUUID();
    const insertTalent = db.prepare(`INSERT INTO library_talents(id,name,deleted_at,created_at,updated_at,demo) VALUES(?,?,?,?,?,0)`);
    insertTalent.run(tXia, '小禾', null, now, now);
    insertTalent.run(tWei, 'AI小威', null, now, now);
    insertTalent.run(tOld, '小山雀', now - 1000, now - 2000, now - 1000);
    insertTalent.run(tUnused, '没片达人', null, now, now);

    // 头像（仅普通工作台签名，只读员工工作台不签名）
    db.prepare(`INSERT INTO library_outfits(id,talent_id,name,thumb_key,avatar_key,sort,created_at)
      VALUES(?,?, '默认', 'thumb/xia.jpg', 'avatar/xia.jpg', 0, ?)`).run(randomUUID(), tXia, now);
    // 风格卡别名：AI小禾 -> 小禾
    db.prepare(`INSERT INTO style_layers(layer,layer_id,demo,active_json,draft_json)
      VALUES('talent', ?, 0, ?, ?)`).run(tXia, JSON.stringify({talent: 'AI小禾'}), '{}');
    // 审计日志曾用名：小威 -> AI小威
    db.prepare(`INSERT INTO audit_logs(id,actor_id,actor_name,action,target_id,changes_json,created_at)
      VALUES(?,?, '测试同事', 'library_talent_update', ?, ?, ?)`).run(randomUUID(), uid, tWei, JSON.stringify({formerName: '小威'}), now);

    const accWei = randomUUID();
    db.prepare(`INSERT INTO accounts(id,name,user_id,group_id,demo,talent_id) VALUES(?, '懂车小陆生活号', ?, 'g1', 0, ?)`).run(accWei, uid, tWei);

    const addVideo = (opts: {
      accountId?: string | null;
      fileKey: string;
      filename: string;
      origin?: 'submit' | 'folder';
      sourceJson?: Record<string, unknown>;
      inJianying?: boolean;
    }) => {
      const id = randomUUID();
      appendWorkspaceEvent(db, user, id, 'submitted', {
        line: 'talk', product: '骨胶原', accountId: opts.accountId ?? null, copy: '测试文案', duration: 60,
      }, now);
      appendWorkspaceEvent(db, user, id, 'ready', {draft: !!opts.inJianying}, now + 1);
      db.prepare(`INSERT INTO source_files(id,video_id,user_id,file_key,filename,folder_ref,origin,product_confirmed,source_json,created_at,demo)
        VALUES(?,?,?,?,?,?,?,1,?,?,0)`).run(
        randomUUID(), id, uid, opts.fileKey, opts.filename, '', opts.origin ?? 'submit',
        JSON.stringify(opts.sourceJson ?? {}), now,
      );
      return id;
    };

    // 1. 已选号视频（账号绑 AI小威，即使旧 source_json 写软删达人也跟着号走）
    const vAcc = addVideo({accountId: accWei, fileKey: 'local:1', filename: '1.mp4', origin: 'folder', sourceJson: {talentId: tOld, talent: '小山雀'}});
    // 2. 未选号数字人视频：带 talentId (小禾)
    const vById = addVideo({fileKey: 'digital:1', filename: 'AI小禾-骨胶原-篇01.mp4', sourceJson: {talentId: tXia, talent: 'AI小禾'}});
    // 3. 未选号数字人视频：无 talentId，只有别名 talent="AI小禾" -> 应归入 小禾
    const vByAlias = addVideo({fileKey: 'digital:2', filename: 'AI小禾-骨胶原-篇02.mp4', sourceJson: {talent: 'AI小禾'}});
    // 4. 未选号数字人视频：无 talentId，只有曾用名 talent="小威" -> 应归入 AI小威
    const vByFormer = addVideo({fileKey: 'digital:3', filename: '小威-骨胶原-篇03.mp4', sourceJson: {talent: '小威'}});
    // 5. 未选号数字人视频：软删达人 小山雀
    const vDeleted = addVideo({fileKey: 'digital:4', filename: '小山雀-骨胶原-篇04.mp4', sourceJson: {talent: '小山雀'}});
    // 6. 未选号数字人视频：不在达人库的外部/分组达人 阮棠
    const vCustom = addVideo({fileKey: 'digital:5', filename: '阮棠-骨胶原-篇05.mp4', sourceJson: {talent: ' 阮棠 '}});
    // 7. 未选号文件夹视频：无 source_json.talent，靠文件名前缀命中已知达人 AI小禾
    const vByFile = addVideo({fileKey: 'local:2', filename: 'AI小禾-文件夹片.mp4', origin: 'folder'});
    // 8. 未选号文件夹视频：非达人前缀「好麦提取视频7-去重-1.mp4」不得误造假达人
    const vUntagged = addVideo({fileKey: 'local:3', filename: '好麦提取视频7-去重-1.mp4', origin: 'folder'});
    // 9. 剪映里未选号视频
    const vJy = addVideo({fileKey: 'digital:6', filename: 'AI小禾-剪映.mp4', sourceJson: {talentId: tXia}, inJianying: true});

    const dto = getWorkspace(db, config, user, now + 1000);
    const byId = new Map(dto.items.map(item => [item.id, item]));
    assert.equal(byId.get(vAcc)?.talentId, tWei);
    assert.equal(byId.get(vById)?.talentId, tXia);
    assert.equal(byId.get(vByAlias)?.talentId, tXia);
    assert.equal(byId.get(vByFormer)?.talentId, tWei);
    assert.equal(byId.get(vDeleted)?.talentId, tOld);
    assert.equal(byId.get(vCustom)?.talentId, 'name:阮棠');
    assert.equal(byId.get(vByFile)?.talentId, tXia);
    assert.equal(byId.get(vUntagged)?.talentId, undefined);
    assert.equal(byId.get(vJy)?.talentId, tXia);

    // 没片达人绝不能漏进 filterData
    assert.equal(dto.filterData.talents?.some(t => t.id === tUnused), false);
    assert.equal(dto.filterData.talents?.some(t => t.name === '好麦提取视频7'), false);
    // 普通工作台给有头像的达人签名
    assert.ok(dto.filterData.talents?.find(t => t.id === tXia)?.avatar);

    // 前端筛选直接吃后端 DTO，达人栏合计严格等于全部
    const cache = new WorkspaceFilterCache();
    const result = cache.read(dto.items, new Map(), new Map(), dto.filterData, emptyWorkspaceFilter);
    assert.equal(result.tabs.pub.sources.all, 8);
    const counts = new Map(result.tabs.pub.talents.map(t => [t.name, t.count]));
    assert.equal(counts.get('小禾'), 3);
    assert.equal(counts.get('AI小威'), 2);
    assert.equal(counts.get('小山雀'), 1);
    assert.equal(counts.get('阮棠'), 1);
    assert.equal(counts.get('未分达人'), 1);
    assert.equal(result.tabs.pub.talents.reduce((n, t) => n + t.count, 0), 8);
    assert.equal(result.tabs.jy.talents.find(t => t.name === '小禾')?.count, 1);

    // 只读员工工作台也具备同等达人解析，但不签私有头像 URL
    const staffDto = readStaffWorkspace(db, user, now + 1000);
    const staffById = new Map(staffDto.items.map(item => [item.id, item]));
    assert.equal(staffById.get(vByAlias)?.talentId, tXia);
    assert.equal(staffById.get(vCustom)?.talentId, 'name:阮棠');
    assert.equal(staffDto.filterData.talents?.find(t => t.id === tXia)?.avatar, undefined);
    assert.equal(staffDto.filterData.accounts.find(a => a.id === accWei)?.avatar, undefined);
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
