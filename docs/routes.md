# 路由索引（M3 生成，按模块步骤同步更新）

> 本文件按 `src/server` 的路由注册语句静态生成，仅用于**快速定位**，不改变任何运行时行为。

## 使用方式

1. 拿到 `/api/xxx`：在下方「按路径检索」表中搜索，直接得到 HTTP 方法、源文件与行号。
2. 想看模块全貌：查「按文件归属」表，再回到 `src/server/app.ts:1044-1075` 的集中注册区看装配入口。
3. 动态路由（循环/条件拼接，表中标为 `(动态)`）需按表内给出的表达式定位到源文件对应行查看。
4. G5 等价性基线口径为 `grep -rhoE '"/api/[A-Za-z0-9_/:.-]+'" src/server | sort -u` 的 72 条双引号静态路径；本索引覆盖全部静态与可展开拼接路径，范围更广。

## 按路径检索

| 方法 | 路径 | 定位（文件:行） |
|---|---|---|
| POST | `(动态) '/api/ad/suggestions/:id/'+action` | `modules/ads/ads-ad-plan-routes.ts:108` |
| POST | `(动态) '/api/library/styles/talents/:id/'+action` | `talent-style-routes.ts:350` |
| POST | `(动态) '/api/make/jobs/:id/'+action` | `modules/producer/producer-jobs.ts:400` |
| POST | `(动态) (demoRoute ? "/api/workspace/mock-" : "/api/ingest/") + kind` | `modules/ingest/ingest.ts:821` |
| POST | `(动态) `${base}/${path}/:uploadId/finish`` | `modules/editing/editing-dist-routes.ts:292` |
| GET | `(动态) management?'/api/manage/stats-covers/:accountId':'/api/stats-covers/:accountId'` | `modules/video/video-data-covers.ts:38` |
| GET | `/` | `app.ts:1037` |
| GET | `/api/account-avatars/:accountId` | `modules/account/account-ingest-routes.ts:68` |
| GET | `/api/accounts` | `app.ts:993` |
| POST | `/api/ad/analyze` | `modules/ads/ads-ad-plan-routes.ts:90` |
| GET | `/api/ad/change-log` | `modules/ads/ads-ad-plan-routes.ts:113` |
| GET | `/api/ad/film` | `modules/ads/ads-ad-routes.ts:75` |
| GET | `/api/ad/overview` | `modules/ads/ads-ad-routes.ts:74` |
| GET | `/api/ad/params` | `modules/ads/ads-ad-plan-routes.ts:70` |
| PUT | `/api/ad/params/:id` | `modules/ads/ads-ad-plan-routes.ts:74` |
| GET | `/api/ad/plan-settings` | `modules/ads/ads-ad-plan-routes.ts:78` |
| PUT | `/api/ad/plan-settings` | `modules/ads/ads-ad-plan-routes.ts:79` |
| GET | `/api/ad/read-requests` | `modules/ads/ads-ad-plan-routes.ts:59` |
| POST | `/api/ad/read-requests` | `modules/ads/ads-ad-plan-routes.ts:55` |
| POST | `/api/ad/reader/accounts` | `modules/ads/ads-ad-routes.ts:60` |
| POST | `/api/ad/reader/heartbeat` | `modules/ads/ads-ad-routes.ts:36` |
| POST | `/api/ad/reader/plan-packages` | `modules/ads/ads-ad-plan-routes.ts:53` |
| POST | `/api/ad/reader/read-requests/:id/finish` | `modules/ads/ads-ad-plan-routes.ts:67` |
| POST | `/api/ad/reader/read-requests/lease` | `modules/ads/ads-ad-plan-routes.ts:63` |
| POST | `/api/ad/reader/status` | `modules/ads/ads-ad-routes.ts:68` |
| POST | `/api/ad/reader/video-days` | `modules/ads/ads-ad-routes.ts:41` |
| GET | `/api/ad/suggestions` | `modules/ads/ads-ad-plan-routes.ts:96` |
| POST | `/api/admin/ad/readers` | `modules/ads/ads-ad-routes.ts:24` |
| DELETE | `/api/admin/ad/readers/:id` | `modules/ads/ads-ad-routes.ts:29` |
| PUT | `/api/admin/ad/settings` | `modules/ads/ads-ad-routes.ts:76` |
| GET | `/api/admin/ad/status` | `modules/ads/ads-ad-routes.ts:32` |
| GET | `/api/admin/ai-settings` | `ai-routes.ts:43` |
| PUT | `/api/admin/ai-settings` | `ai-routes.ts:44` |
| GET | `/api/admin/ai-settings/models` | `ai-routes.ts:45` |
| POST | `/api/admin/ai-settings/test` | `ai-routes.ts:46` |
| POST | `/api/admin/ai-settings/test-result` | `ai-routes.ts:51` |
| GET | `/api/admin/audit` | `app.ts:830` |
| GET | `/api/admin/backup-status` | `modules/perf/perf-perf.ts:99` |
| PUT | `/api/admin/benchmarks/:id/preview-source` | `benchmark-previews.ts:34` |
| GET | `/api/admin/channel-notifications` | `modules/producer/producer-make.ts:44` |
| GET | `/api/admin/editing-queue/making` | `backlog.ts:87` |
| GET | `/api/admin/editing-queue/readers` | `queue-readers-routes.ts:34` |
| POST | `/api/admin/editing-queue/readers` | `queue-readers-routes.ts:19` |
| DELETE | `/api/admin/editing-queue/readers/:id` | `queue-readers-routes.ts:35` |
| POST | `/api/admin/editing-queue/snapshot` | `backlog.ts:100` |
| GET | `/api/admin/festivals` | `benchmark-routes.ts:147` |
| POST | `/api/admin/festivals` | `benchmark-routes.ts:151` |
| DELETE | `/api/admin/festivals/:id` | `benchmark-routes.ts:157` |
| PATCH | `/api/admin/festivals/:id` | `benchmark-routes.ts:152` |
| POST | `/api/admin/festivals/rematch` | `benchmark-routes.ts:158` |
| PATCH | `/api/admin/groups/:id` | `app.ts:634` |
| GET | `/api/admin/hot-settings` | `modules/hot/hot-ranking.ts:165` |
| PUT | `/api/admin/hot-settings` | `modules/hot/hot-ranking.ts:166` |
| GET | `/api/admin/make-settings` | `modules/producer/producer-make.ts:42` |
| PUT | `/api/admin/make-settings` | `modules/producer/producer-make.ts:43` |
| GET | `/api/admin/perf` | `modules/perf/perf-perf.ts:95` |
| GET | `/api/admin/perf-settings` | `modules/perf/perf-perf.ts:96` |
| PUT | `/api/admin/perf-settings` | `modules/perf/perf-perf.ts:97` |
| POST | `/api/admin/producer/jobs/:id/unblock` | `modules/producer/producer-jobs.ts:679` |
| GET | `/api/admin/producer/monthly` | `modules/producer/producer-jobs.ts:680` |
| GET | `/api/admin/producer/settings` | `modules/producer/producer-jobs.ts:675` |
| PUT | `/api/admin/producer/settings` | `modules/producer/producer-jobs.ts:676` |
| GET | `/api/admin/producer/status` | `modules/producer/producer-jobs.ts:670` |
| POST | `/api/admin/producer/workers` | `modules/producer/producer-jobs.ts:662` |
| DELETE | `/api/admin/producer/workers/:id` | `modules/producer/producer-jobs.ts:669` |
| GET | `/api/admin/rise-settings` | `modules/video/video-data.ts:37` |
| PUT | `/api/admin/rise-settings` | `modules/video/video-data.ts:38` |
| DELETE | `/api/admin/tokens/:id` | `app.ts:811` |
| GET | `/api/admin/users` | `app.ts:650` |
| POST | `/api/admin/users` | `app.ts:675` |
| GET | `/api/admin/users/:id` | `app.ts:670` |
| PATCH | `/api/admin/users/:id` | `app.ts:693` |
| POST | `/api/admin/users/:id/reset-password` | `app.ts:768` |
| GET | `/api/admin/users/:id/tokens` | `app.ts:800` |
| POST | `/api/admin/users/import` | `app.ts:843` |
| POST | `/api/auth/login` | `app.ts:406` |
| POST | `/api/auth/logout` | `app.ts:426` |
| GET | `/api/auth/me` | `app.ts:416` |
| POST | `/api/auth/password` | `app.ts:443` |
| POST | `/api/auth/token/login` | `app.ts:411` |
| GET | `/api/benchmark-covers/:id` | `benchmark-routes.ts:141` |
| GET | `/api/benchmarks` | `benchmark-routes.ts:76` |
| POST | `/api/benchmarks` | `benchmark-routes.ts:100` |
| DELETE | `/api/benchmarks/:id` | `benchmark-routes.ts:119` |
| GET | `/api/benchmarks/:id` | `benchmark-routes.ts:113` |
| PATCH | `/api/benchmarks/:id` | `benchmark-routes.ts:114` |
| POST | `/api/benchmarks/:id/assign` | `benchmark-routes.ts:126` |
| GET | `/api/benchmarks/:id/preview` | `benchmark-previews.ts:47` |
| POST | `/api/benchmarks/:id/preview/finish` | `benchmark-previews.ts:67` |
| POST | `/api/benchmarks/:id/preview/prepare` | `benchmark-previews.ts:53` |
| POST | `/api/benchmarks/check` | `benchmark-routes.ts:95` |
| GET | `/api/benchmarks/ranking` | `benchmark-routes.ts:85` |
| GET | `/api/config` | `app.ts:1016` |
| GET | `/api/dashboard` | `modules/dashboard/dashboard.ts:417` |
| POST | `/api/dashboard/assignments` | `modules/dashboard/dashboard.ts:509` |
| GET | `/api/dashboard/export` | `modules/dashboard/dashboard.ts:583` |
| POST | `/api/dashboard/nudges` | `modules/dashboard/dashboard.ts:466` |
| POST | `/api/dashboard/resolutions` | `modules/dashboard/dashboard.ts:429` |
| POST | `/api/dashboard/shares` | `modules/dashboard/dashboard.ts:559` |
| POST | `/api/device-diagnostics` | `device-diagnostics.ts:87` |
| POST | `/api/device-log-pulls/:id/fail` | `device-log-pulls.ts:233` |
| POST | `/api/device-log-pulls/:id/upload` | `device-log-pulls.ts:243` |
| GET | `/api/device-log-pulls/next` | `device-log-pulls.ts:220` |
| GET | `/api/device/ai-credentials` | `ai-routes.ts:21` |
| POST | `/api/device/ai-jobs/:id/claim` | `ai-routes.ts:27` |
| POST | `/api/device/ai-usage` | `ai-routes.ts:32` |
| GET | `/api/editing-queue/making` | `backlog.ts:106` |
| POST | `/api/editing-queue/snapshot` | `backlog.ts:114` |
| POST | `/api/editing/agent/commands/:commandId/result` | `modules/editing/editing-agent-routes.ts:101` |
| POST | `/api/editing/agent/heartbeat` | `modules/editing/editing-agent-routes.ts:90` |
| GET | `/api/editing/cloud-delivery/feedback` | `workflow-review-routes.ts:188` |
| POST | `/api/editing/cloud-delivery/register` | `workflow-review-routes.ts:135` |
| POST | `/api/editing/cloud-delivery/upload-prepare` | `workflow-review-routes.ts:109` |
| GET | `/api/editing/dist/activity` | `modules/editing/editing-dist-routes.ts:144` |
| GET | `/api/editing/dist/delivery` | `modules/editing/editing-dist-routes.ts:133` |
| POST | `/api/editing/dist/events` | `modules/editing/editing-dist-routes.ts:157` |
| GET | `/api/editing/dist/groups/:groupId/agent-commands` | `modules/editing/editing-agent-routes.ts:78` |
| POST | `/api/editing/dist/groups/:groupId/agent-commands` | `modules/editing/editing-agent-routes.ts:73` |
| GET | `/api/editing/dist/groups/:groupId/agent-commands/:commandId` | `modules/editing/editing-agent-routes.ts:84` |
| POST | `/api/editing/dist/groups/:groupId/agent-installer` | `modules/editing/editing-agent-routes.ts:53` |
| GET | `/api/editing/dist/groups/:groupId/agent-keys` | `modules/editing/editing-agent-routes.ts:42` |
| POST | `/api/editing/dist/groups/:groupId/agent-keys` | `modules/editing/editing-agent-routes.ts:47` |
| POST | `/api/editing/dist/groups/:groupId/agent-keys/:keyId/revoke` | `modules/editing/editing-agent-routes.ts:67` |
| GET | `/api/editing/dist/groups/:groupId/config` | `modules/editing/editing-dist-routes.ts:245` |
| PUT | `/api/editing/dist/groups/:groupId/config` | `modules/editing/editing-dist-routes.ts:248` |
| GET | `/api/editing/dist/groups/:groupId/control` | `modules/editing/editing-dist-routes.ts:255` |
| PATCH | `/api/editing/dist/groups/:groupId/control` | `modules/editing/editing-dist-routes.ts:256` |
| GET | `/api/editing/dist/groups/:groupId/delivery` | `modules/editing/editing-dist-routes.ts:246` |
| PATCH | `/api/editing/dist/groups/:groupId/delivery` | `modules/editing/editing-dist-routes.ts:247` |
| POST | `/api/editing/dist/groups/:groupId/help/close-stale` | `modules/editing/editing-dist-routes.ts:235` |
| GET | `/api/editing/dist/groups/:groupId/packs` | `modules/editing/editing-dist-routes.ts:263` |
| PUT | `/api/editing/dist/groups/:groupId/packs` | `modules/editing/editing-dist-routes.ts:270` |
| GET | `/api/editing/dist/groups/:groupId/queue-snapshots` | `modules/editing/editing-dist-routes.ts:241` |
| GET | `/api/editing/dist/groups/:groupId/setup` | `modules/editing/editing-dist-routes.ts:250` |
| PUT | `/api/editing/dist/groups/:groupId/setup` | `modules/editing/editing-dist-routes.ts:251` |
| GET | `/api/editing/dist/help` | `modules/editing/editing-dist-routes.ts:219` |
| POST | `/api/editing/dist/help/:eventId/close` | `modules/editing/editing-dist-routes.ts:225` |
| GET | `/api/editing/dist/issues` | `modules/editing/editing-dist-routes.ts:187` |
| POST | `/api/editing/dist/issues/:issueId/close` | `modules/editing/editing-dist-routes.ts:207` |
| POST | `/api/editing/dist/logs/:uploadId/finish` | `modules/editing/editing-dist-routes.ts:174` |
| POST | `/api/editing/dist/logs/prepare` | `modules/editing/editing-dist-routes.ts:169` |
| POST | `/api/editing/dist/machine` | `modules/editing/editing-dist-routes.ts:164` |
| GET | `/api/editing/dist/overview` | `modules/editing/editing-dist-routes.ts:179` |
| POST | `/api/editing/dist/packs/prepare` | `modules/editing/editing-dist-routes.ts:287` |
| POST | `/api/editing/dist/rules/prepare` | `modules/editing/editing-dist-routes.ts:289` |
| GET | `/api/editing/dist/state` | `modules/editing/editing-dist-routes.ts:107` |
| GET | `/api/editing/dist/styles` | `modules/editing/editing-dist-routes.ts:135` |
| POST | `/api/editing/style-samples/:id/fail` | `talent-style-routes.ts:215` |
| POST | `/api/editing/style-samples/:id/finish` | `talent-style-routes.ts:210` |
| POST | `/api/editing/style-samples/:id/progress` | `talent-style-routes.ts:176` |
| POST | `/api/editing/style-samples/:id/uploads/finish` | `talent-style-routes.ts:192` |
| POST | `/api/editing/style-samples/:id/uploads/prepare` | `talent-style-routes.ts:188` |
| POST | `/api/editing/style-samples/claim` | `talent-style-routes.ts:164` |
| GET | `/api/editing/styles` | `talent-style-routes.ts:152` |
| POST | `/api/editing/styles/import` | `talent-style-routes.ts:220` |
| POST | `/api/editing/styles/import/files/:uploadId/finish` | `talent-style-routes.ts:246` |
| GET | `/api/groups` | `app.ts:581` |
| PATCH | `/api/groups/:id/library` | `app.ts:594` |
| GET | `/api/health` | `app.ts:401` |
| GET | `/api/hot-source-covers/:id` | `cover-routes.ts:27` |
| POST | `/api/ingest/account-avatar` | `modules/account/account-ingest-routes.ts:42` |
| POST | `/api/ingest/account-reads` | `modules/ingest/ingest.ts:795` |
| POST | `/api/ingest/account-sales` | `modules/account/account-ingest-routes.ts:19` |
| POST | `/api/ingest/account-stats` | `modules/ingest/ingest.ts:765` |
| POST | `/api/ingest/channel-notifications` | `modules/ingest/ingest.ts:812` |
| POST | `/api/ingest/events` | `modules/ingest/ingest.ts:462` |
| POST | `/api/ingest/stats-cover` | `modules/video/video-data-covers.ts:18` |
| GET | `/api/ingest/video-preview/enabled` | `modules/video/video-preview.ts:55` |
| POST | `/api/ingest/video-preview/finish` | `modules/video/video-preview.ts:123` |
| POST | `/api/ingest/video-preview/prepare` | `modules/video/video-preview.ts:111` |
| POST | `/api/ingest/video-preview/status` | `modules/video/video-preview.ts:93` |
| POST | `/api/ingest/video-preview/targets` | `modules/video/video-preview.ts:56` |
| POST | `/api/ingest/video-preview/wanted` | `modules/video/video-preview.ts:64` |
| POST | `/api/ingest/video-share` | `modules/video/video-share-routes.ts:34` |
| PUT | `/api/launcher/control` | `modules/launcher/launcher-launcher.ts:130` |
| POST | `/api/launcher/heartbeat` | `modules/launcher/launcher-launcher.ts:80` |
| POST | `/api/launcher/lease` | `modules/launcher/launcher-launcher.ts:84` |
| POST | `/api/launcher/machines` | `modules/launcher/launcher-launcher.ts:132` |
| DELETE | `/api/launcher/machines/:id` | `modules/launcher/launcher-launcher.ts:137` |
| POST | `/api/launcher/pair` | `modules/launcher/launcher-launcher.ts:69` |
| POST | `/api/launcher/precheck` | `modules/launcher/launcher-launcher.ts:103` |
| POST | `/api/launcher/reserve` | `modules/launcher/launcher-launcher.ts:112` |
| POST | `/api/launcher/result` | `modules/launcher/launcher-launcher.ts:128` |
| GET | `/api/launcher/status` | `modules/launcher/launcher-launcher.ts:129` |
| PUT | `/api/launcher/talents/:talentId/limit` | `modules/launcher/launcher-launcher.ts:131` |
| GET | `/api/library/account-talents` | `modules/library/library-routes.ts:227` |
| POST | `/api/library/account-talents` | `modules/library/library-routes.ts:237` |
| POST | `/api/library/images/:id/ready` | `modules/library/library-routes.ts:196` |
| GET | `/api/library/import-source` | `modules/library/library-routes.ts:257` |
| GET | `/api/library/intros` | `modules/intro/intros.ts:164` |
| DELETE | `/api/library/intros/:id` | `modules/intro/intros.ts:237` |
| PATCH | `/api/library/intros/:id` | `modules/intro/intros.ts:214` |
| GET | `/api/library/intros/:id/preview` | `modules/intro/intros.ts:137` |
| POST | `/api/library/intros/:id/ready` | `modules/intro/intros.ts:192` |
| POST | `/api/library/intros/:id/restore` | `modules/intro/intros.ts:241` |
| POST | `/api/library/intros/uploads` | `modules/intro/intros.ts:180` |
| GET | `/api/library/intros/uploads/:id` | `modules/intro/intro-uploads.ts:61` |
| POST | `/api/library/intros/uploads/:id/abort` | `modules/intro/intro-uploads.ts:96` |
| POST | `/api/library/intros/uploads/:id/complete` | `modules/intro/intro-uploads.ts:75` |
| POST | `/api/library/intros/uploads/:id/cover` | `modules/intro/intro-uploads.ts:91` |
| POST | `/api/library/intros/uploads/:id/parts/:n` | `modules/intro/intro-uploads.ts:64` |
| DELETE | `/api/library/outfits/:id` | `modules/library/library-routes.ts:215` |
| PATCH | `/api/library/outfits/:id` | `modules/library/library-routes.ts:214` |
| POST | `/api/library/outfits/:id/image` | `modules/library/library-routes.ts:216` |
| POST | `/api/library/outfits/:id/ready` | `modules/library/library-routes.ts:217` |
| GET | `/api/library/product-names` | `modules/library/library-routes.ts:134` |
| GET | `/api/library/products` | `modules/library/library-routes.ts:135` |
| POST | `/api/library/products` | `modules/library/library-routes.ts:161` |
| DELETE | `/api/library/products/:id` | `modules/library/library-routes.ts:180` |
| PATCH | `/api/library/products/:id` | `modules/library/library-routes.ts:166` |
| POST | `/api/library/products/:id/clone-price-review` | `modules/library/library-routes.ts:140` |
| POST | `/api/library/products/:id/images` | `modules/library/library-routes.ts:181` |
| GET | `/api/library/products/:id/images/:kind/model` | `modules/library/library-routes.ts:150` |
| GET | `/api/library/recent-talent` | `modules/library/library-routes.ts:252` |
| GET | `/api/library/styles` | `talent-style-routes.ts:250` |
| GET | `/api/library/styles/samples/:id` | `talent-style-routes.ts:293` |
| PATCH | `/api/library/styles/talents/:id` | `talent-style-routes.ts:257` |
| POST | `/api/library/styles/talents/:id/activate` | `talent-style-routes.ts:303` |
| POST | `/api/library/styles/talents/:id/intro/file` | `talent-style-routes.ts:270` |
| POST | `/api/library/styles/talents/:id/intro/finish` | `talent-style-routes.ts:282` |
| POST | `/api/library/styles/talents/:id/intro/prepare` | `talent-style-routes.ts:266` |
| POST | `/api/library/styles/talents/:id/rollback` | `talent-style-routes.ts:326` |
| POST | `/api/library/styles/talents/:id/sample` | `talent-style-routes.ts:286` |
| GET | `/api/library/talents` | `modules/library/library-routes.ts:206` |
| POST | `/api/library/talents` | `modules/library/library-routes.ts:207` |
| DELETE | `/api/library/talents/:id` | `modules/library/library-routes.ts:212` |
| PATCH | `/api/library/talents/:id` | `modules/library/library-routes.ts:208` |
| POST | `/api/library/talents/:id/outfits` | `modules/library/library-routes.ts:213` |
| DELETE | `/api/library/talents/:id/voice` | `modules/library/library-routes.ts:226` |
| POST | `/api/library/talents/:id/voice` | `modules/library/library-routes.ts:221` |
| POST | `/api/library/talents/:id/voice/ready` | `modules/library/library-routes.ts:222` |
| POST | `/api/library/uploads/:id/file` | `modules/library/library-routes.ts:187` |
| GET | `/api/make/enabled` | `modules/producer/producer-jobs.ts:291` |
| GET | `/api/make/jobs` | `modules/producer/producer-jobs.ts:370` |
| POST | `/api/make/jobs` | `modules/producer/producer-jobs.ts:296` |
| GET | `/api/make/jobs/:id` | `modules/producer/producer-jobs.ts:378` |
| POST | `/api/make/jobs/:id/cancel` | `modules/producer/producer-jobs.ts:420` |
| POST | `/api/make/jobs/:id/confirm-lines` | `modules/producer/producer-jobs.ts:428` |
| GET | `/api/make/jobs/:id/download` | `modules/producer/producer-jobs.ts:435` |
| POST | `/api/make/jobs/:id/submit` | `modules/producer/producer-jobs.ts:379` |
| POST | `/api/make/jobs/:id/uploads/finish` | `modules/producer/producer-jobs.ts:527` |
| POST | `/api/make/jobs/:id/uploads/prepare` | `modules/producer/producer-jobs.ts:526` |
| GET | `/api/make/source-count` | `modules/producer/producer-jobs.ts:365` |
| GET | `/api/make/submissions/:id` | `modules/producer/producer-jobs.ts:338` |
| POST | `/api/make/submissions/:id/replace` | `modules/producer/producer-jobs.ts:342` |
| POST | `/api/make/submissions/:id/reserve` | `modules/producer/producer-jobs.ts:297` |
| GET | `/api/manage` | `modules/library/library-manage.ts:250` |
| GET | `/api/manage/accounts/:accountId` | `modules/library/library-manage.ts:261` |
| GET | `/api/manage/accounts/:accountId/issues` | `modules/library/library-manage.ts:255` |
| GET | `/api/manage/device-health` | `device-diagnostics.ts:115` |
| GET | `/api/manage/device-health/:id` | `device-diagnostics.ts:120` |
| POST | `/api/manage/device-health/:id/log-pull` | `device-log-pulls.ts:148` |
| GET | `/api/manage/device-health/:id/log-pull/:requestId/download` | `device-log-pulls.ts:187` |
| POST | `/api/manage/device-health/:id/log-pull/:requestId/download-ticket` | `device-log-pulls.ts:175` |
| GET | `/api/manage/device-health/log-pulls` | `device-log-pulls.ts:141` |
| GET | `/api/manage/overview` | `modules/library/library-manage.ts:251` |
| POST | `/api/manage/preview` | `modules/video/video-preview.ts:187` |
| GET | `/api/manage/publish-calendar` | `modules/publish/publish-calendar.ts:168` |
| GET | `/api/manage/publish-calendar/day` | `modules/publish/publish-calendar.ts:175` |
| DELETE | `/api/me/avatar` | `avatar-routes.ts:50` |
| PUT | `/api/me/avatar` | `avatar-routes.ts:15` |
| GET | `/api/media/:id` | `modules/ingest/ingest.ts:925` |
| GET | `/api/mobile-publish` | `modules/publish/mobile-publish.ts:262` |
| POST | `/api/mobile-publish/cancel` | `modules/publish/mobile-publish.ts:474` |
| POST | `/api/mobile-publish/confirm` | `modules/publish/mobile-publish.ts:403` |
| POST | `/api/mobile-publish/draft` | `modules/publish/mobile-publish.ts:347` |
| POST | `/api/perf` | `modules/perf/perf-perf.ts:92` |
| POST | `/api/producer/claim` | `modules/producer/producer-jobs.ts:540` |
| POST | `/api/producer/heartbeat` | `modules/producer/producer-jobs.ts:530` |
| POST | `/api/producer/jobs/:id/blocked` | `modules/producer/producer-jobs.ts:605` |
| POST | `/api/producer/jobs/:id/fail` | `modules/producer/producer-jobs.ts:656` |
| POST | `/api/producer/jobs/:id/finish` | `modules/producer/producer-jobs.ts:609` |
| POST | `/api/producer/jobs/:id/generation-receipt` | `modules/producer/producer-jobs.ts:553` |
| POST | `/api/producer/jobs/:id/progress` | `modules/producer/producer-jobs.ts:578` |
| POST | `/api/producer/jobs/:id/uploads/finish` | `modules/producer/producer-jobs.ts:529` |
| POST | `/api/producer/jobs/:id/uploads/prepare` | `modules/producer/producer-jobs.ts:528` |
| POST | `/api/producer/jobs/:id/wait-lines` | `modules/producer/producer-jobs.ts:597` |
| GET | `/api/product-shots/:id` | `modules/workspace/routes-part3.ts:288` |
| GET | `/api/qihao` | `qihao-routes.ts:19` |
| POST | `/api/qihao/auto-login-notice` | `qihao-routes.ts:47` |
| GET | `/api/qihao/auto-ready` | `qihao-routes.ts:44` |
| POST | `/api/qihao/exclude` | `qihao-routes.ts:30` |
| PATCH | `/api/qihao/gate` | `qihao-routes.ts:25` |
| GET | `/api/qihao/made-needs` | `qihao-routes.ts:66` |
| POST | `/api/qihao/made-report` | `qihao-routes.ts:96` |
| GET | `/api/qihao/preparations` | `qihao-routes.ts:40` |
| GET | `/api/qihao/preparations/:id` | `qihao-routes.ts:58` |
| POST | `/api/qihao/remove` | `qihao-routes.ts:35` |
| POST | `/api/qihao/sources` | `qihao-sources.ts:43` |
| GET | `/api/qihao/sources/:id/cover` | `qihao-sources.ts:117` |
| POST | `/api/qihao/sources/:id/fail` | `qihao-sources.ts:112` |
| POST | `/api/qihao/sources/:id/finish` | `qihao-sources.ts:95` |
| POST | `/api/qihao/sources/:id/prepare` | `qihao-sources.ts:68` |
| PATCH | `/api/qihao/talent` | `qihao-routes.ts:20` |
| GET | `/api/search` | `modules/search/search.ts:52` |
| POST | `/api/sso/lite` | `lite-sso.ts:37` |
| GET | `/api/staff/activity` | `modules/staff/staff-staff.ts:64` |
| GET | `/api/team` | `modules/staff/staff-team.ts:69` |
| POST | `/api/team/nudges` | `modules/staff/staff-team.ts:81` |
| GET | `/api/video-data` | `modules/video/video-data.ts:532` |
| POST | `/api/video-data/preview` | `modules/video/video-preview.ts:186` |
| GET | `/api/video-data/read-summary` | `modules/video/video-data.ts:527` |
| GET | `/api/video-data/talents` | `modules/video/video-data.ts:528` |
| GET | `/api/videos` | `app.ts:1004` |
| POST | `/api/videos/:id/restore-publishing` | `backlog.ts:118` |
| GET | `/api/web-build` | `app.ts:405` |
| GET | `/api/workflow/reviews` | `workflow-review-routes.ts:231` |
| GET | `/api/workflow/reviews/:id` | `workflow-review-routes.ts:259` |
| POST | `/api/workflow/reviews/:id/approve` | `workflow-review-routes.ts:283` |
| POST | `/api/workflow/reviews/:id/reject` | `workflow-review-routes.ts:287` |
| GET | `/api/workspace` | `modules/workspace/routes-part2.ts:87` |
| POST | `/api/workspace/aliases` | `modules/workspace/routes-part3.ts:143` |
| POST | `/api/workspace/benchmark-background` | `benchmark-routes.ts:168` |
| POST | `/api/workspace/benchmark-capabilities` | `benchmark-routes.ts:211` |
| POST | `/api/workspace/benchmark-cover` | `benchmark-routes.ts:134` |
| POST | `/api/workspace/benchmark-identify` | `benchmark-routes.ts:159` |
| POST | `/api/workspace/benchmark-refresh/claim` | `benchmark-routes.ts:212` |
| POST | `/api/workspace/benchmark-refresh/result` | `benchmark-routes.ts:216` |
| DELETE | `/api/workspace/chats/:id` | `modules/workspace/routes-part3.ts:412` |
| POST | `/api/workspace/chats/:id/action` | `modules/workspace/routes-part4.ts:85` |
| POST | `/api/workspace/chats/open` | `modules/workspace/routes-part3.ts:322` |
| GET | `/api/workspace/copy-library` | `modules/library/library-copy-library-routes.ts:19` |
| GET | `/api/workspace/copy-library/detail` | `modules/library/library-copy-library-routes.ts:28` |
| GET | `/api/workspace/copy-library/page` | `modules/library/library-copy-library-routes.ts:24` |
| POST | `/api/workspace/copy-library/rewrite` | `modules/library/library-copy-library-routes.ts:48` |
| GET | `/api/workspace/discarded` | `modules/workspace/routes-part2.ts:215` |
| POST | `/api/workspace/discarded` | `modules/workspace/routes-part2.ts:218` |
| POST | `/api/workspace/discarded/restore` | `modules/workspace/routes-part2.ts:246` |
| POST | `/api/workspace/files` | `modules/workspace/routes-part2.ts:322` |
| GET | `/api/workspace/hot` | `modules/workspace/routes-part1.ts:86` |
| POST | `/api/workspace/hot-preview` | `modules/workspace/routes-part3.ts:126` |
| GET | `/api/workspace/hot-removed` | `modules/hot/hot-removals-routes.ts:13` |
| POST | `/api/workspace/hot-source/cover` | `cover-routes.ts:12` |
| POST | `/api/workspace/hot-source/model-result` | `ai-routes.ts:83` |
| POST | `/api/workspace/hot-source/read-shots` | `ai-routes.ts:69` |
| POST | `/api/workspace/hot-source/transcribe` | `ai-routes.ts:56` |
| DELETE | `/api/workspace/hot/:id` | `modules/hot/hot-removals-routes.ts:17` |
| POST | `/api/workspace/hot/:id/restore` | `modules/hot/hot-removals-routes.ts:28` |
| POST | `/api/workspace/imported` | `modules/workspace/routes-part2.ts:597` |
| POST | `/api/workspace/intros/context` | `modules/workspace/routes-part1.ts:97` |
| PATCH | `/api/workspace/intros/selection` | `modules/workspace/routes-part1.ts:165` |
| GET | `/api/workspace/make-policy` | `modules/producer/producer-make.ts:22` |
| GET | `/api/workspace/make-prefs` | `modules/producer/producer-make.ts:93` |
| PUT | `/api/workspace/make-prefs` | `modules/producer/producer-make.ts:94` |
| POST | `/api/workspace/mock-events` | `modules/workspace/routes-part2.ts:287` |
| POST | `/api/workspace/preview` | `modules/workspace/routes-part3.ts:114` |
| POST | `/api/workspace/product-links` | `modules/workspace/routes-part3.ts:163` |
| POST | `/api/workspace/product-shots` | `modules/workspace/routes-part3.ts:202` |
| DELETE | `/api/workspace/product-shots/:id` | `modules/workspace/routes-part3.ts:307` |
| POST | `/api/workspace/product-shots/model-result` | `modules/workspace/routes-part3.ts:197` |
| GET | `/api/workspace/publish-day` | `modules/workspace/routes-part2.ts:98` |
| PATCH | `/api/workspace/publish-drafts` | `modules/workspace/routes-part2.ts:170` |
| POST | `/api/workspace/publish-jobs` | `modules/workspace/routes-part4.ts:397` |
| GET | `/api/workspace/publish-jobs/:id` | `modules/workspace/routes-part5.ts:89` |
| POST | `/api/workspace/publish-jobs/:id/attempt` | `modules/workspace/routes-part4.ts:380` |
| POST | `/api/workspace/publish-jobs/:id/intro-check` | `modules/workspace/routes-part4.ts:372` |
| POST | `/api/workspace/publish-jobs/:id/prepare` | `modules/workspace/routes-part4.ts:365` |
| POST | `/api/workspace/publish-jobs/:id/results` | `modules/workspace/routes-part5.ts:219` |
| POST | `/api/workspace/publish-jobs/recover-unstarted` | `modules/workspace/routes-part4.ts:360` |
| POST | `/api/workspace/publish-records/:publicationId/confirm-absent` | `modules/workspace/routes-part5.ts:130` |
| PATCH | `/api/workspace/publish-records/:publicationId/intro` | `modules/workspace/routes-part1.ts:174` |
| POST | `/api/workspace/publish-records/capture-checks` | `modules/workspace/routes-part5.ts:116` |
| POST | `/api/workspace/publish-records/reconcile` | `modules/workspace/routes-part5.ts:139` |
| POST | `/api/workspace/publish-repeats` | `modules/workspace/routes-part2.ts:120` |
| DELETE | `/api/workspace/publish-repeats/:id` | `modules/workspace/routes-part2.ts:154` |
| PATCH | `/api/workspace/publish-repeats/:id` | `modules/workspace/routes-part2.ts:152` |
| GET | `/api/workspace/publish-repeats/sources` | `modules/workspace/routes-part2.ts:105` |
| POST | `/api/workspace/remix/plan` | `modules/producer/producer-make.ts:52` |
| POST | `/api/workspace/report` | `modules/workspace/routes-part2.ts:635` |
| POST | `/api/workspace/review-marks` | `modules/workspace/routes-part2.ts:103` |
| POST | `/api/workspace/sph-resolve` | `ai-routes.ts:88` |
| POST | `/api/workspace/submission-duplicates` | `modules/workspace/routes-part2.ts:317` |
| POST | `/api/workspace/submission-hashes` | `modules/workspace/routes-part2.ts:313` |
| POST | `/api/workspace/video-names` | `modules/workspace/routes-part2.ts:264` |
| PATCH | `/api/workspace/videos/:id` | `modules/workspace/routes-part2.ts:544` |
| GET | `/index.html` | `app.ts:1038` |

## 按文件归属

| 源文件 | 路由数 |
|---|---:|
| `producer-jobs.ts` | 32 |
| `modules/editing/editing-dist-routes.ts` | 28 |
| `library-routes.ts` | 26 |
| `app.ts` | 24 |
| `benchmark-routes.ts` | 20 |
| `modules/workspace/routes-part2.ts` | 19 |
| `talent-style-routes.ts` | 19 |
| `modules/ads/ads-ad-plan-routes.ts` | 13 |
| `ai-routes.ts` | 12 |
| `launcher.ts` | 11 |
| `qihao-routes.ts` | 11 |
| `modules/ads/ads-ad-routes.ts` | 10 |
| `modules/workspace/routes-part3.ts` | 10 |
| `modules/editing/editing-agent-routes.ts` | 9 |
| `video-preview.ts` | 8 |
| `device-log-pulls.ts` | 7 |
| `make.ts` | 7 |
| `modules/intro/intros.ts` | 7 |
| `workflow-review-routes.ts` | 7 |
| `dashboard.ts` | 6 |
| `ingest.ts` | 6 |
| `modules/workspace/routes-part4.ts` | 6 |
| `backlog.ts` | 5 |
| `modules/intro/intro-uploads.ts` | 5 |
| `modules/workspace/routes-part5.ts` | 5 |
| `perf.ts` | 5 |
| `qihao-sources.ts` | 5 |
| `video-data.ts` | 5 |
| `benchmark-previews.ts` | 4 |
| `copy-library-routes.ts` | 4 |
| `manage.ts` | 4 |
| `mobile-publish.ts` | 4 |
| `modules/workspace/routes-part1.ts` | 4 |
| `account-ingest.ts` | 3 |
| `device-diagnostics.ts` | 3 |
| `hot-removals-routes.ts` | 3 |
| `queue-readers-routes.ts` | 3 |
| `avatar-routes.ts` | 2 |
| `cover-routes.ts` | 2 |
| `hot-ranking.ts` | 2 |
| `publish-calendar.ts` | 2 |
| `team.ts` | 2 |
| `video-data-covers.ts` | 2 |
| `lite-sso.ts` | 1 |
| `search.ts` | 1 |
| `staff.ts` | 1 |
| `video-share-routes.ts` | 1 |

合计：**376** 条路由注册，分布在 **47** 个文件中（其中 6 条为循环/条件动态拼接，需查看表达式）。
