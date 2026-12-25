// Additive: never change a migration already applied on another installation.
export const manageMigration={version:45,name:'account_sales_and_manage',sql:`
CREATE TABLE account_sales(
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 day TEXT NOT NULL,final INTEGER NOT NULL CHECK(final IN (0,1)),captured_at INTEGER NOT NULL,
 amount_fen INTEGER NOT NULL CHECK(amount_fen>=0),orders INTEGER NOT NULL CHECK(orders>=0),
 buyers INTEGER NOT NULL CHECK(buyers>=0),refund_fen INTEGER NOT NULL CHECK(refund_fen>=0),
 demo INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account_id,day)
);
CREATE INDEX sales_demo_day ON account_sales(demo,day);
ALTER TABLE accounts ADD COLUMN avatar_filename TEXT;
ALTER TABLE accounts ADD COLUMN avatar_at INTEGER;
CREATE INDEX accounts_manage ON accounts(demo,retired_at,group_id);
CREATE INDEX manage_items_account_time ON publish_items(account_id,published_at,result);
CREATE INDEX manage_items_account_schedule ON publish_items(account_id,scheduled_at,result);
CREATE INDEX manage_notifications_account_time ON channel_notifications(account_id,captured_at);
CREATE INDEX manage_stats_product_capture ON account_stats(account_id,captured_at)
 WHERE json_extract(extra_json,'$.product.id') IS NOT NULL;
CREATE INDEX manage_ad_day ON ad_video_days(day);
`};
