export const adPlanIdleCostMigration = {
  version: 90,
  name: 'ad_plan_idle_cost',
  sql: `
    ALTER TABLE ad_plan_packages ADD COLUMN idle_cost_fen INTEGER
      CHECK (idle_cost_fen IS NULL OR (typeof(idle_cost_fen)='integer' AND idle_cost_fen BETWEEN 0 AND cost_fen));
  `,
};
