import type { LedgerDatabase } from "../../db.js";

export interface SearchPerson { id: string; name: string; groupName: string | null; role: string }
export interface SearchAccount { id: string; name: string; ownerName: string; groupName: string | null }
export interface SearchTalent { id: string; name: string }
export interface SearchProduct { id: string; name: string }

/** 语句参数：管理员看全公司，组长只看本组。 */
export interface SearchScope { q: string; demo: number; isAdmin: number; groupId: string | null }
/** 资料库（达人/产品）只有环境维度，不分小组。 */
export type LibraryScope = Pick<SearchScope, "q" | "demo">;

/**
 * 搜索域仓储：只做 SQL 与语句准备。
 * 语句在装配期（createSearchRepository）准备一次，请求期只绑定参数。
 */
export function createSearchRepository(db: LedgerDatabase) {
  const people = db.prepare(`
    SELECT u.id, u.name, g.name AS groupName,
           CASE WHEN u.role = 'member' AND u.team_lead = 1 THEN 'teamLead' ELSE u.role END AS role
    FROM users u
    LEFT JOIN groups g ON g.id = u.group_id AND g.demo = u.demo
    WHERE u.demo = @demo AND (@isAdmin = 1 OR u.group_id = @groupId)
      AND u.status = 'active' AND u.role IN ('member', 'leader')
      AND (instr(lower(u.name), lower(@q)) > 0 OR instr(lower(u.phone), lower(@q)) > 0)
    ORDER BY u.name, u.id LIMIT 8
  `);
  const accounts = db.prepare(`
    SELECT a.id, a.name, u.name AS ownerName, g.name AS groupName
    FROM accounts a
    JOIN users u ON u.id = a.user_id AND u.demo = a.demo AND u.status = 'active'
    LEFT JOIN groups g ON g.id = a.group_id AND g.demo = a.demo
    WHERE a.demo = @demo AND (@isAdmin = 1 OR (a.group_id = @groupId AND u.group_id = @groupId))
      AND a.retired_at IS NULL
      AND (instr(lower(a.name), lower(@q)) > 0 OR instr(lower(a.finder_id), lower(@q)) > 0
           OR instr(lower(a.id), lower(@q)) > 0)
    ORDER BY a.name, a.id LIMIT 8
  `);
  const talents = db.prepare(`
    SELECT id, name FROM library_talents
    WHERE demo = @demo AND deleted_at IS NULL AND instr(lower(name), lower(@q)) > 0
    ORDER BY name, id LIMIT 8
  `);
  const products = db.prepare(`
    SELECT p.id, p.name FROM library_products p
    WHERE p.demo = @demo AND p.deleted_at IS NULL
      AND (instr(lower(p.name), lower(@q)) > 0 OR p.id IN (
        SELECT product_id FROM library_product_aliases WHERE instr(lower(alias), lower(@q)) > 0
      ))
    ORDER BY p.name, p.id LIMIT 8
  `);

  return {
    people: (scope: SearchScope) => people.all(scope) as SearchPerson[],
    accounts: (scope: SearchScope) => accounts.all(scope) as SearchAccount[],
    talents: (scope: LibraryScope) => talents.all(scope) as SearchTalent[],
    products: (scope: LibraryScope) => products.all(scope) as SearchProduct[],
  };
}

export type SearchRepository = ReturnType<typeof createSearchRepository>;