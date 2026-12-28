// 模块结构护栏（只读静态检查，不参与构建/运行时）。
// 约定：src/server/modules/<域>/ 内只有路由文件可以注册 HTTP 路由，
// 业务文件只导出能力（查询、命令、领域函数），由 routes.ts 组装。
// 允许注册路由的文件：routes.ts、*-routes.ts、routes/ 目录下的文件。
// 既有混合文件固化在基线里，只报新增违规；用 --write-baseline 重新生成基线。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MODULES = 'src/server/modules';
const BASELINE_FILE = 'scripts/module-structure-baseline.json';
const ROUTE_CALL = /\bapp\s*\.\s*(get|post|put|patch|delete|route|all)\s*\(/;
const ALLOWED_FILE = /(^|\/)(routes\.ts|[^/]+-routes\.ts)$/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name).replace(/\\/g, '/');
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.ts')) out.push(p);
  }
  return out;
}

// 注释里提到 app.get 不算注册；去掉行注释与块注释后再匹配。
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const files = walk(MODULES).filter(file => {
  const parts = file.split('/');
  // 模块根目录（modules/index.ts、modules/context.ts）不是某个域的业务文件。
  return parts.length > 4;
});

const offenders = [];
for (const file of files) {
  const rel = file.slice(file.indexOf(MODULES));
  if (ALLOWED_FILE.test(rel) || rel.includes('/routes/')) continue;
  const text = stripComments(readFileSync(join(ROOT, file), 'utf8'));
  if (ROUTE_CALL.test(text)) offenders.push(rel);
}

if (process.argv.includes('--write-baseline')) {
  const next = {
    _comment: '以下业务文件仍在各自文件里注册 HTTP 路由，属历史遗留，只减不增。新增路由请写到 routes.ts / *-routes.ts / routes/。',
    routeInDomainFiles: [...new Set(offenders)].sort(),
  };
  writeFileSync(BASELINE_FILE, JSON.stringify(next, null, 2) + '\n');
  console.log(`[check-module-structure] 已写入基线：${next.routeInDomainFiles.length} 个历史遗留文件`);
  process.exit(0);
}

const baseline = existsSync(BASELINE_FILE)
  ? new Set(JSON.parse(readFileSync(BASELINE_FILE, 'utf8')).routeInDomainFiles || [])
  : new Set();

const added = offenders.filter(file => !baseline.has(file));
const fixed = [...baseline].filter(file => !offenders.includes(file));

if (added.length) {
  console.error(`[check-module-structure] 发现 ${added.length} 处新增违规：业务文件里注册了 HTTP 路由。`);
  for (const file of added) console.error(`  ${file}（请把路由移到同域 routes.ts / *-routes.ts / routes/）`);
  console.error('  确认属历史遗留时执行：node scripts/check-module-structure.mjs --write-baseline');
  process.exit(1);
}
if (fixed.length) {
  console.log(`[check-module-structure] 提示：${fixed.length} 个基线文件已不再注册路由，可执行 --write-baseline 收紧基线。`);
}
console.log(`[check-module-structure] 通过：检查 ${files.length} 个模块文件，新增违规 0，基线遗留 ${baseline.size} 个。`);