// M14 依赖方向护栏（只读静态检查，不参与构建/运行时）。
// 目标：防止 server 分层与 web features 出现回退式横向 import。
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, extname } from 'node:path';

const ROOT = process.cwd();
const SERVER = 'src/server';
const WEB_FEATURES = 'src/web/features';

// M25：目录归属归档后，原先根目录互引的既有调用全部落在 modules/<域>/ 下，
// 统一固化为基线快照。护栏只报「新增边 / 新增例外」，禁止扩张此表。
const BASELINE = JSON.parse(readFileSync(new URL('./layer-deps-baseline.json', import.meta.url), 'utf8'));
const ALLOWED_MODULE_EDGES = new Map(Object.entries(BASELINE.moduleEdges).map(([k, v]) => [k, new Set(v)]));
// M32：web features 之间禁止运行时横向 import，既有跨域调用固化为基线快照，只报新增边。
const ALLOWED_WEB_FEATURE_EDGES = new Map(
  Object.entries(BASELINE.webFeatureEdges || {}).map(([k, v]) => [k, new Set(v)]),
);
const ALLOWED_INFRA_MODULE_EXCEPTIONS = new Set(BASELINE.infraModuleExceptions);
const ALLOWED_MIGRATION_EXCEPTIONS = new Set([
  'src/server/migrations/intro-product-migration.ts -> src/server/modules/intro/intro-products.ts',
  'src/server/migrations/benchmark-migration.ts -> src/server/modules/benchmark/benchmark-seed.ts',
]);
// M21+ 职责分层：auth/、utils/ 属于 server 下层，不得反向依赖业务 modules/。
// 已存在且经确认的合法例外，禁止再新增。
const ROLE_LAYERS = ['auth', 'utils'];
// M29：web/auth 已并入 src/web/features/auth/，由 WEB_FEATURES 覆盖，不再单列。
// M32：web/lib（通用请求等基础能力）与 web/hooks（跨域 React hook）同为下层，不得运行时依赖 server。
const WEB_ROLE_DIRS = ['utils', 'lib', 'hooks'];
const ALLOWED_ROLE_MODULE_EXCEPTIONS = new Set([
  'src/server/auth/auth.ts -> src/server/modules/media/avatar-store.ts',
]);
// M19 归档暴露的既有 web -> server 运行时引用，禁止再新增
const ALLOWED_WEB_EXCEPTIONS = new Set([
  'src/web/features/overview/Overview.tsx -> src/server/utils/video-data-time.ts',
  // M27 目录归属归档后暴露的既有 web -> server 运行时引用（原 Manage.tsx 位于 web 根目录，不受分层检查）
  'src/web/features/admin/Manage.tsx -> src/server/utils/video-data-time.ts',
]);

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p.replace(/\\/g, '/'));
  }
  return out;
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec);
  const stem = base.endsWith('.js') ? base.slice(0, -3) : base;
  const cands = spec.endsWith('/')
    ? [join(base, 'index.ts'), join(base, 'index.tsx')]
    : base.endsWith('.js')
      ? [stem + '.ts', stem + '.tsx', stem + '.mjs', base]
      : [base, base + '.ts', base + '.tsx', base + '.mjs', join(base, 'index.ts'), join(base, 'index.tsx')];
  for (const c of cands) {
    if (existsSync(c) && statSync(c).isFile()) return relative(ROOT, c).replace(/\\/g, '/');
  }
  return null;
}

const IMPORT_RE = /(?:from\s+|import\s*\(\s*)(['"])(\.[^'"]+)\1/g;
const violations = [];
const files = [
  ...walk(SERVER),
  ...walk(WEB_FEATURES),
  ...WEB_ROLE_DIRS.flatMap((d) => walk(`src/web/${d}`)),
];

for (const file of files) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const before = text.slice(Math.max(0, m.index - 2000), m.index);
    const stmt = before.slice(before.lastIndexOf(';') + 1);
    const typeOnly = /^\s*(?:export\s+)?import\s+type\b/.test(stmt);
    const target = resolveImport(file, m[2]);
    if (!target) continue;
    if (target.startsWith(SERVER + '/modules/')) {
      if (file.startsWith(SERVER + '/infra/') && !ALLOWED_INFRA_MODULE_EXCEPTIONS.has(`${file} -> ${target}`)) {
        violations.push(`${file} -> ${target} (infra 禁止依赖 modules)`);
      }
      for (const layer of ROLE_LAYERS) {
        if (file.startsWith(`${SERVER}/${layer}/`)) {
          const edge = `${file} -> ${target}`;
          if (!ALLOWED_ROLE_MODULE_EXCEPTIONS.has(edge)) {
            violations.push(`${edge} (${layer} 职责层禁止依赖 modules)`);
          }
        }
      }
      if (file.startsWith(SERVER + '/migrations/')) {
        const edge = `${file} -> ${target}`;
        if (!ALLOWED_MIGRATION_EXCEPTIONS.has(edge)) {
          violations.push(`${edge} (migrations 禁止依赖 modules)`);
        }
      }
      const fa = file.split('/'), ta = target.split('/');
      if (file.startsWith(SERVER + '/modules/') && file !== SERVER + '/modules/index.ts' &&
          target.startsWith(SERVER + '/modules/') && fa[3] !== ta[3]) {
        const allowed = ALLOWED_MODULE_EDGES.get(fa[3]);
        if (!allowed || !allowed.has(ta[3])) {
          violations.push(`${file} -> ${target} (禁止 modules/${fa[3]} 横向依赖 modules/${ta[3]})`);
        }
      }
    }
    const webGuarded = file.startsWith(WEB_FEATURES + '/') ||
      WEB_ROLE_DIRS.some((d) => file.startsWith(`src/web/${d}/`));
    if (!typeOnly && webGuarded && target.startsWith(SERVER + '/')) {
      const edge = `${file} -> ${target}`;
      if (!ALLOWED_WEB_EXCEPTIONS.has(edge)) {
        violations.push(`${edge} (web 分层目录禁止运行时依赖 server)`);
      }
    }
    // features/<a> 之间禁止运行时横向依赖，既有边见基线 webFeatureEdges，禁止新增。
    if (!typeOnly && file.startsWith(WEB_FEATURES + '/') && target.startsWith(WEB_FEATURES + '/')) {
      const from = file.split('/')[3];
      const to = target.split('/')[3];
      if (from !== to) {
        const allowed = ALLOWED_WEB_FEATURE_EDGES.get(from);
        if (!allowed || !allowed.has(to)) {
          violations.push(`${file} -> ${target} (禁止 features/${from} 横向依赖 features/${to})`);
        }
      }
    }
  }
}

if (violations.length) {
  console.error(`[check-layer-deps] 发现 ${violations.length} 处依赖方向违规：`);
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log(`[check-layer-deps] 通过：检查 ${files.length} 个文件，无新增跨层/横向依赖违规。`);
