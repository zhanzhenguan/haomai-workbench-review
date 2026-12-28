import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { LedgerDatabase } from "../../db.js";
import { searchQuery } from "./schema.js";
import { createSearchService } from "./service.js";

interface SearchOptions {
  db: LedgerDatabase;
  auth: (req: FastifyRequest) => Promise<void>;
}

const registerSearch: FastifyPluginAsync<SearchOptions> = async (app, { db, auth }) => {
  const search = createSearchService(db);
  app.get("/api/search", { preHandler: auth }, async req => {
    const user = req.auth!.user;
    search.authorize(user);
    const { q } = searchQuery.parse(req.query);
    return search.search(user, q);
  });
};

export default registerSearch;