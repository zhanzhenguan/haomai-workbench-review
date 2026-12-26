import {permissionFlags} from '../src/server/auth/permission-flags.js';
import { randomUUID } from "node:crypto";
import type { LedgerDatabase } from "../src/server/db.js";
import { hashPassword, initialPassword, DAY } from "../src/server/auth/auth.js";
import type { Role } from "../src/shared/schema.js";
import { discardDemoMedia } from "../src/server/maintenance.js";
import {seedVideoDataDemo} from './video-data-demo.js';
export const referencePeople: {
  name: string;
  phone: string;
  group: string | null;
  role: Role;
  accs: string[];
  ver?: string;
  minutes?: number;
}[] = [
  {
    name: "[你的名字]",
    phone: "13800000000",
    group: null,
    role: "admin",
    accs: [],
    ver: "0.2.24",
    minutes: 0,
  },
  {
    name: "[组长]",
    phone: "13800000001",
    group: "g1",
    role: "leader",
    accs: [],
    ver: "0.2.24",
    minutes: 18,
  },
  {
    name: "同事1",
    phone: "13800000011",
    group: "g1",
    role: "member",
    accs: ["周周见Zhou博闻", "周周见Zhou分享", "周周见Zhou讲故事"],
    ver: "0.2.24",
    minutes: 2,
  },
  {
    name: "同事3",
    phone: "13800138003",
    group: "g1",
    role: "member",
    accs: [
      "安然生活号",
      "安然解读",
      "安然日常号",
      "安然好物分享",
      "安然好物号",
    ],
    ver: "0.2.24",
    minutes: 0,
  },
  {
    name: "同事5",
    phone: "13800000015",
    group: "g1",
    role: "member",
    accs: ["青禾生活号", "青禾解读", "青禾日常号"],
    ver: "0.2.24",
    minutes: 1165,
  },
  {
    name: "[二组组长]",
    phone: "13900000201",
    group: "g2",
    role: "leader",
    accs: [],
    ver: "0.2.24",
    minutes: 50,
  },
  {
    name: "[二组某人]",
    phone: "13900000212",
    group: "g2",
    role: "member",
    accs: ["姐妹们的日常生活", "[视频号 B]"],
    ver: "0.2.19",
    minutes: 35,
  },
  {
    name: "[二组某人 2]",
    phone: "13900000218",
    group: "g2",
    role: "member",
    accs: ["[视频号 C]"],
    ver: "0.2.19",
    minutes: 318,
  },
  {
    name: "[三组某人]",
    phone: "13700000305",
    group: "g3",
    role: "member",
    accs: ["陆远舟"],
    ver: "0.2.19",
    minutes: 190,
  },
  {
    name: "[四组某人]",
    phone: "13600000407",
    group: "g4",
    role: "member",
    accs: ["[四组号 A]", "[四组号 B]"],
    ver: "0.2.24",
    minutes: 228,
  },
];
function realisticVideos(
  k: number,
  a: number,
  worker: number,
  idle: boolean,
  group: string | null,
  now: number,
) {
  const hour = 3600000;
  const entries: {
    status: string;
    submitted: number;
    reason: string | null;
  }[] = [];
  const add = (status: string, age: number, reason: string | null = null) =>
    entries.push({ status, submitted: now - age, reason });
  // 历史作品多数已发，人数/号数/作品数各不相同；迟迟没发的号只留两例。
  for (let n = 0; n < 6 + ((k * 7 + a * 11) % 14); n++)
    add(
      "published",
      (5 + ((k * 13 + a * 5 + n * 7) % 85)) * DAY + ((n * 37) % 600) * 60000,
    );
  if (!idle) add("published", (2 + ((k * 11 + a * 7) % 29)) * hour);
  if (a === 0) {
    for (let n = 0; n < k % 4; n++)
      add("making", (18 + ((k * 23 + n * 31) % 185)) * 60000);
    if (worker < 2)
      add(
        "making",
        (group === "g4" && worker === 1 ? 73 : 6 + worker * 3) * hour,
        worker === 0 ? "缺产品图" : "对不上文案",
      );
    for (let n = 0; n < 1 + (k % 3); n++)
      add("ready", (2 + ((k + n * 2) % 9)) * hour);
    if (worker === 0) add("ready", (29 + (k % 7)) * hour);
    for (let n = 0; n < (k * 2 + 1) % 3; n++)
      add("in_jianying", (3 + ((k + n * 3) % 15)) * hour);
  }
  return entries;
}
export async function seedDemo(
  db: LedgerDatabase,
  {
    prototype = false,
    now = Date.now(),
    testPassword,
  }: { prototype?: boolean; now?: number; testPassword?: string } = {},
) {
  if (db.prepare("SELECT 1 FROM users WHERE demo=1").get())
    throw new Error("已有演示数据，先运行 wipe:demo；不会覆盖现有账号");
  const people = referencePeople.map((p) => ({ ...p }));
  if (!prototype)
    for (let g = 1; g <= 4; g++) {
      const target = [10, 10, 9, 11][g - 1];
      let n = people.filter((p) => p.group === "g" + g).length;
      while (n < target) {
        n++;
        people.push({
          name: `${["爆发组", "二组", "三组", "四组"][g - 1]}同事${n}`,
          phone: `135${g}${String(n).padStart(7, "0")}`,
          group: "g" + g,
          role: n === 2 && g >= 3 ? "leader" : "member",
          accs: [`演示${g}组${n}号`],
          ver: "0.2.24",
          minutes: n * 10,
        });
      }
    }
  const prepared: {
    person: (typeof people)[number];
    password: string;
    hash: string;
    id: string;
  }[] = [];
  for (const person of people) {
    const password = testPassword || initialPassword();
    prepared.push({
      person,
      password,
      hash: await hashPassword(password),
      id: randomUUID(),
    });
  }
  if (
    prepared.some((p) =>
      db.prepare("SELECT 1 FROM users WHERE phone=?").get(p.person.phone),
    )
  )
    throw new Error("演示手机号与现有账号冲突，未写入任何数据");
  db.transaction(() => {
    const mirrorGroup = db.prepare(`INSERT INTO groups(id,name,demo,created_at)
      SELECT 'demo-'||id,name||'（演示）',1,? FROM groups WHERE id=? AND demo=0
      ON CONFLICT(id) DO NOTHING`);
    for (const id of new Set(people.flatMap(person => person.group ? [person.group] : []))) {
      if(permissionFlags.isolateDemo) mirrorGroup.run(now, id);
    }
    prepared.forEach(({ person: p, hash, id }, k) => {
      const groupId = permissionFlags.isolateDemo && p.group ? 'demo-' + p.group : p.group;
      const worker = prepared
        .filter((x) => x.person.group === p.group && x.person.accs.length)
        .findIndex((x) => x.id === id);
      db.prepare(
        "INSERT INTO users(id,name,phone,group_id,role,password_hash,must_change_password,demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)",
      ).run(
        id,
        p.name,
        p.phone,
        groupId,
        p.role,
        hash,
        testPassword ? 0 : 1,
        now - k * 1000,
        now,
      );
      if (p.ver)
        db.prepare(
          "INSERT INTO clients(id,user_id,device_id,name,version,last_seen_at,demo) VALUES (?,?,?,?,?,?,1)",
        ).run(
          randomUUID(),
          id,
          "demo-" + k,
          "演示电脑" + k,
          p.ver,
          now - (p.minutes || 0) * 60000,
        );
      p.accs.forEach((name, a) => {
        const accountId = randomUUID();
        db.prepare(
          "INSERT INTO accounts(id,name,group_id,user_id,last_published_at,demo) VALUES (?,?,?,?,?,1)",
        ).run(accountId, name, groupId, id, now - ((k + a) % 5) * DAY);
        const entries = prototype
          ? Array.from({ length: 2 }, (_, v) => ({
              submitted: now - ((k * 3 + v * 7) % 90) * DAY - 600000,
              status: v === 0 ? "making" : "ready",
              reason: v === 0 && k % 3 === 0 ? "缺产品图" : null,
            }))
          : realisticVideos(
              k,
              a,
              worker,
              (p.phone === "13800000015" && a === 1) ||
                (p.phone === "13600000407" && a === 1),
              p.group,
              now,
            );
        for (const [v, entry] of entries.entries()) {
          const videoId = randomUUID(),
            { submitted, status, reason } = entry;
          db.prepare(
            "INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,status,stuck_reason,submitted_at,ready_at,imported_at,published_at,demo,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)",
          ).run(
            videoId,
            v % 2 ? "talk" : "autoedit",
            id,
            accountId,
            ["诺特兰德骨胶原", "潮汕牛肉丸", "诺特兰德叶黄素"][v % 3],
            "演示文案，仅供本机验收。",
            58 + v,
            status,
            reason,
            submitted,
            status !== "making" ? submitted + 60000 : null,
            status === "in_jianying" ? submitted + 120000 : null,
            status === "published" ? submitted + 180000 : null,
            now,
          );
          const publicationId = randomUUID();
          const record = (
            type: string,
            at: number,
            data: Record<string, unknown>,
          ) => {
            const eventId = randomUUID();
            db.prepare(
              "INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,1)",
            ).run(
              randomUUID(),
              eventId,
              videoId,
              id,
              type,
              at,
              at,
              JSON.stringify({
                client_event_id: eventId,
                video_id: videoId,
                occurred_at: at,
                type,
                data,
              }),
            );
            return eventId;
          };
          record("submitted", submitted, {
            line: v % 2 ? "talk" : "autoedit",
            accountId,
            product: ["诺特兰德骨胶原", "潮汕牛肉丸", "诺特兰德叶黄素"][v % 3],
            copy: "演示文案，仅供本机验收。",
            duration: 58 + v,
          });
          if (status !== "making") record("ready", submitted + 60000, {});
          if (status === "in_jianying")
            record("imported", submitted + 120000, {});
          if (reason) record("problem", submitted + 1000, { reason });
          if (status === "published") {
            const eventId = record("publication_result", submitted + 180000, {
              publicationId,
              accountId,
              result: "published",
              publishedAt: submitted + 180000,
              isOriginal: true,
              description: "演示发布",
            });
            db.prepare(
              "INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,description,created_at,demo,client_publication_id,event_at,event_key) VALUES (?,?,?,?,'published',1,?,?,1,?,?,?)",
            ).run(
              randomUUID(),
              videoId,
              accountId,
              submitted + 180000,
              "演示发布",
              submitted + 180000,
              publicationId,
              submitted + 180000,
              eventId,
            );
            if (!prototype) {
              const scale = (k + a * 3 + v) % 5;
              db.prepare(
                "INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'publication',1)",
              ).run(
                randomUUID(),
                accountId,
                videoId,
                "demo-history-" + videoId,
                "演示发布",
                58 + v,
                submitted + 180000,
                [37, 240, 980, 4300, 17000][scale] + v * 13,
                [1, 7, 36, 210, 850][scale],
                [0, 2, 6, 11, 32][scale],
                (k + v) % 43,
                now,
              );
            }
          }
        }
      });
    });
    if (!prototype) {seedHotDemo(db, now);seedVideoDataDemo(db,now);}
  })();
  return prepared.map((p) => ({
    id: p.id,
    name: p.person.name,
    phone: p.person.phone,
    role: p.person.role,
    initialPassword: p.password,
  }));
}
function seedHotDemo(db: LedgerDatabase, now: number) {
  const examples = [
    {
      phone: "13800000011",
      key: "t4",
      product: "诺特兰德骨胶原",
      shares: 611,
      video: true,
    },
    {
      phone: "13900000212",
      key: "t2",
      product: "潮汕牛肉丸",
      shares: 580,
      video: false,
    },
    {
      phone: "13700000305",
      key: "t6",
      product: "诺特兰德叶黄素",
      shares: 547,
      video: false,
    },
    {
      phone: "13800138003",
      key: "t8",
      product: "牛友约牛肉丸",
      shares: 502,
      video: true,
    },
    {
      phone: "13900000212",
      key: "t12",
      product: "诺特兰德骨胶原",
      shares: 412,
      video: false,
    },
    {
      phone: "13800000015",
      key: "t5",
      product: "修正水飞蓟籽油葛根片",
      shares: 198,
      video: true,
    },
    {
      phone: "13800000011",
      key: "t3",
      product: "潮汕牛肉丸",
      shares: 180,
      video: true,
    },
    {
      phone: "13800138003",
      key: "t11",
      product: "潮汕牛肉丸",
      shares: 141,
      video: true,
    },
    {
      phone: "13800000015",
      key: "t13",
      product: "诺特兰德益生菌",
      shares: 120,
      video: false,
    },
  ];
  examples.forEach((x, k) => {
    const owner = db
      .prepare("SELECT * FROM users WHERE phone=? AND demo=1")
      .get(x.phone) as any;
    const a = db
      .prepare("SELECT * FROM accounts WHERE user_id=? ORDER BY name LIMIT 1")
      .get(owner.id) as any;
    const id = randomUUID(),
      pub = randomUUID(),
      at = now - (k % 5) * DAY - 3600000,
      submitted = at - 3600000,
      copy =
        "人过了四十，挑适合自己的" + x.product + "。演示内容，不用于发布。";
    db.prepare(
      "INSERT INTO videos(id,line,user_id,account_id,product,copy,duration,cover_path,preview_path,status,submitted_at,ready_at,published_at,demo,updated_at) VALUES (?,'talk',?,?,?,?,?,?,?,'published',?,?,?,1,?)",
    ).run(
      id,
      owner.id,
      a.id,
      x.product,
      copy,
      58 + k,
      "/demo/封面/" + x.key + ".jpg",
      x.video ? "/demo/视频/" + x.key + ".mp4" : null,
      submitted,
      submitted + 60000,
      at,
      at,
    );
    const events = [
      {
        type: "submitted",
        at: submitted,
        data: {
          line: "talk",
          accountId: a.id,
          product: x.product,
          copy,
          duration: 58 + k,
        },
      },
      { type: "ready", at: submitted + 60000, data: {} },
      {
        type: "publication_result",
        at,
        data: {
          publicationId: pub,
          accountId: a.id,
          result: "published",
          publishedAt: at,
          isOriginal: true,
          description: x.product,
        },
      },
    ];
    let key = "";
    for (const e of events) {
      key = randomUUID();
      db.prepare(
        "INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo) VALUES (?,?,?,?,?,?,?,?,1)",
      ).run(
        randomUUID(),
        key,
        id,
        owner.id,
        e.type,
        e.at,
        e.at,
        JSON.stringify({
          client_event_id: key,
          video_id: id,
          occurred_at: e.at,
          type: e.type,
          data: e.data,
        }),
      );
    }
    db.prepare(
      "INSERT INTO publications(id,video_id,account_id,published_at,result,is_original,description,client_publication_id,created_at,event_at,event_key,demo) VALUES (?,?,?,?,'published',1,?,?,?,?,?,1)",
    ).run(randomUUID(), id, a.id, at, x.product, pub, at, at, key);
    db.prepare(
      "INSERT INTO account_stats(id,account_id,video_id,external_id,description,duration,published_at,plays,likes,shares,comments,captured_at,match_method,demo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'publication',1)",
    ).run(
      randomUUID(),
      a.id,
      id,
      "demo-hot-" + k,
      x.product,
      58 + k,
      at,
      32410 - k * 2400,
      1904 - k * 130,
      x.shares,
      32 - k,
      now,
    );
  });
  db.prepare(
    "UPDATE accounts SET last_published_at=(SELECT MAX(published_at) FROM publications WHERE account_id=accounts.id AND result='published') WHERE demo=1 AND EXISTS (SELECT 1 FROM publications WHERE account_id=accounts.id AND result='published')",
  ).run();
  db.prepare(
    "UPDATE clients SET is_editor=1 WHERE demo=1 AND device_id='demo-9'",
  ).run();
}
export function wipeDemo(db: LedgerDatabase, dataDir?: string) {
  // 演示账号一旦关联了无演示标记的真实记录，拒绝清理，防止级联误删。
  for (const table of [
    "accounts",
    "clients",
    "videos",
    "video_events",
    "product_links",
    "source_files",
    "product_descriptions",
    "product_shots",
    "conversations",
    "publish_jobs",
  ])
    if (
      db
        .prepare(
          `SELECT 1 FROM ${table} t JOIN users u ON u.id=t.user_id WHERE u.demo=1 AND t.demo=0 LIMIT 1`,
        )
        .get()
    )
      throw new Error(`演示账号关联了真实 ${table}，已停止清理`);
  for (const table of ["publications", "account_stats", "account_reads"])
    if (
      db
        .prepare(
          `SELECT 1 FROM ${table} t JOIN accounts a ON a.id=t.account_id WHERE a.demo=1 AND t.demo=0 LIMIT 1`,
        )
        .get()
    )
      throw new Error(`演示视频号关联了真实 ${table}，已停止清理`);
  for (const table of [
    "video_events",
    "publications",
    "account_stats",
    "assignments",
    "media_uploads",
    "hot_shares",
  ])
    if (
      db
        .prepare(
          `SELECT 1 FROM ${table} t JOIN videos v ON v.id=t.video_id WHERE v.demo=1 AND t.demo=0 LIMIT 1`,
        )
        .get()
    )
      throw new Error(`演示片子关联了真实 ${table}，已停止清理`);
  for (const [table, columns] of [
    ["assignments", ["assignee_id", "actor_id"]],
    ["nudges", ["target_id", "actor_id"]],
    ["resolutions", ["actor_id"]],
  ] as const)
    for (const column of columns)
      if (
        db
          .prepare(
            `SELECT 1 FROM ${table} t JOIN users u ON u.id=t.${column} WHERE u.demo=1 AND t.demo=0 LIMIT 1`,
          )
          .get()
      )
        throw new Error(`演示账号关联了真实 ${table}，已停止清理`);
  if (
    db
      .prepare(
        "SELECT 1 FROM product_aliases a JOIN users u ON u.id=a.actor_id WHERE u.demo=1 AND a.demo=0",
      )
      .get()
  )
    throw new Error("演示账号关联了真实产品叫法，已停止清理");
  if (
    db
      .prepare(
        "SELECT 1 FROM publish_items i JOIN publish_jobs j ON j.id=i.job_id WHERE j.demo=1 AND i.demo=0",
      )
      .get()
  )
    throw new Error("演示发布单关联了真实片子，已停止清理");
  if (
    db
      .prepare(
        "SELECT 1 FROM account_habits h JOIN accounts a ON a.id=h.account_id WHERE a.demo=1 AND h.demo=0 LIMIT 1",
      )
      .get()
  )
    throw new Error("演示视频号关联了真实使用习惯，已停止清理");
  if (
    db
      .prepare(
        "SELECT 1 FROM videos v JOIN accounts a ON a.id=v.account_id WHERE a.demo=1 AND v.demo=0 LIMIT 1",
      )
      .get()
  )
    throw new Error("演示视频号关联了真实片子，已停止清理");
  const mediaNames = dataDir
    ? (
        db
          .prepare(
            "SELECT path filename FROM media_uploads WHERE demo=1 UNION SELECT filename FROM product_shots WHERE demo=1 UNION SELECT filename FROM stats_covers WHERE account_id IN (SELECT id FROM accounts WHERE demo=1)",
          )
          .all() as { filename: string }[]
      ).map((r) => r.filename)
    : [];
  const count = db.transaction(() => {
    db.prepare("DELETE FROM settings WHERE key='ad_plan_settings_demo'").run();
    for (const table of [
      "ad_change_log", "ad_suggestions", "ad_plan_packages", "ad_plan_batches", "ad_read_requests", "ad_product_params",
      "publish_items",
      "publish_jobs",
      "conversations",
      "product_shots",
      "product_descriptions",
      "product_aliases",
      "source_files",
      "resolutions",
      "nudges",
      "assignments",
      "account_stats",
      "account_reads",
      "publications",
      "product_links",
      "account_habits",
      "video_events",
      "videos",
      "accounts",
      "clients",
      "audit_logs",
    ])
      db.prepare(`DELETE FROM ${table} WHERE demo=1`).run();
    return db.prepare("DELETE FROM users WHERE demo=1").run().changes;
  })();
  if (dataDir) discardDemoMedia(db, dataDir, mediaNames);
  return count;
}
