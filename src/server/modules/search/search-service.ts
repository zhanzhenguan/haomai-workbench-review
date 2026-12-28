import { ApiError } from "../../auth/auth.js";
import type { UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import { createSearchRepository } from "./search-repository.js";
import type { SearchAccount, SearchPerson, SearchProduct, SearchTalent } from "./search-repository.js";

export type { SearchAccount, SearchPerson, SearchProduct, SearchTalent };

export interface SearchResults {
  people: SearchPerson[];
  accounts: SearchAccount[];
  talents: SearchTalent[];
  products: SearchProduct[];
}

/**
 * 搜索域：按当前用户能看到的范围检索人员、视频号、达人与产品。
 * 权限判断留在 service，SQL 全部由 repository 承担；routes.ts 只负责鉴权与入参校验。
 */
export function createSearchService(db: LedgerDatabase) {
  const repository = createSearchRepository(db);

  return {
    authorize(user: UserRow) {
      if (user.role !== "admin" && user.role !== "leader") {
        throw new ApiError(403, "FORBIDDEN", "只有管理员和组长能搜索");
      }
    },
    search(user: UserRow, q: string): SearchResults {
      const library = { q, demo: user.demo };
      const team = { ...library, isAdmin: Number(user.role === "admin"), groupId: user.group_id };
      return {
        people: repository.people(team),
        accounts: repository.accounts(team),
        talents: repository.talents(library),
        products: repository.products(library),
      };
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;