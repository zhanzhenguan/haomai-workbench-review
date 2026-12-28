import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { ApiError } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import { createSearchService } from "./service.js";

const searchQuery = z.object({
  q: z.string().trim().min(1, "请输入搜索词")
    .refine(value => [...value].length <= 50, "搜索词最多 50 个字"),
});

interface SearchOptions {
  db: LedgerDatabase;
  auth: (req: FastifyRequest) => Promise<void>;
}

const registerSearch: FastifyPluginAsync<SearchOptions> = async (app, { db, auth }) => {
  const search = createSearchService(db);
  app.get("/api/search", { preHandler: auth }, async req => {
    const user = req.auth!.user;
    if (user.role !== "admin" && user.role !== "leader") {
      throw new ApiError(403, "FORBIDDEN", "只有管理员和组长能搜索");
    }
    const { q } = searchQuery.parse(req.query);
    return search(user, q);
  });
};

export default registerSearch;