// M14 依赖方向护栏（只读静态检查，不参与构建/运行时）。
// 目标：防止 server 分层与 web features 出现回退式横向 import。
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, extname } from 'node:path';

const ROOT = process.cwd();
const SERVER = 'src/server';
const WEB_FEATURES = 'src/web/features';

// 已存在且经确认的合法跨模块依赖（M4–M9 搬迁后的既有调用，禁止再新增）
const ALLOWED_MODULE_EDGES = new Map([
  ['workspace', new Set(['intro'])],
  ['editing', new Set(['workspace'])],
]);
const ALLOWED_MIGRATION_EXCEPTIONS = new Set([
  'src/server/migrations/intro-product-migration.ts -> src/server/modules/intro/intro-products.ts',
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
  for (const ext of ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx']) {
    if (existsSync(base + ext) && statSync(base + ext).isFile()) {
      return relative(ROOT, base + ext).replace(/\\/g, '/');
    }
  }
  return null;
}

const IMPORT_RE = /(?:from\s+|import\s*\(\s*)(['"])(\.[^'"]+)\1/g;
const violations = [];
const files = [...walk(SERVER), ...walk(WEB_FEATURES)];

for (const file of files) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const before = text.slice(Math.max(0, m.index - 300), m.index);
    const lastImport = before.lastIndexOf('import');
    const typeOnly = lastImport >= 0 && /^import\s+type\b/.test(before.slice(lastImport));
    const target = resolveImport(file, m[2]);
    if (!target) continue;
    if (target.startsWith(SERVER + '/modules/')) {
      if (file.startsWith(SERVER + '/infra/')) {
        violations.push(`${file} -> ${target} (infra 禁止依赖 modules)`);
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
    if (!typeOnly && file.startsWith(WEB_FEATURES + '/') && target.startsWith(SERVER + '/')) {
      violations.push(`${file} -> ${target} (web/features 禁止运行时依赖 server)`);
    }
  }
}

if (violations.length) {
  console.error(`[check-layer-deps] 发现 ${violations.length} 处依赖方向违规：`);
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log(`[check-layer-deps] 通过：检查 ${files.length} 个文件，无新增跨层/横向依赖违规。`);
