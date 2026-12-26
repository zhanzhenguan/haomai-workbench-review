# WorkspaceController.ts 方法索引（M12 结项）

> 文件 5323 行、188 个类方法（含 `// @ts-nocheck`）。物理跨文件拆分在「不动测试 / 不动现有逻辑」铁律下受阻（见 `docs/全仓重构方案.md` 6.5 节 M12 行），本索引用于替代拆分达成「可定位性」目标。

## 测试契约约束

- `tests/web/publish-paste-relax-controller.test.ts`：`ts.transpileModule(readFileSync("../src/web/features/workspace/WorkspaceController.ts"))` + `vm.runInNewContext` 单文件转译加载，跨文件 `import` 在 mock require 下不可用。
- `tests/server/library-catalog.test.ts`：正则 `/  recognizeProduct\(name: string\) \{([\s\S]*?)\n  \}/` 直接从本文件提取方法体。
- `tests/server/workspace-delivery.test.ts`：esbuild 按单文件入口打包模拟。

## 方法分区索引（行号为当前文件位置）

### 初始化 / 状态与基础工具（37）

| 行号 | 方法 |
|---:|---|
| 136 | `settleDatePicks` |
| 170 | `setNativeState` |
| 176 | `refreshWithdrawal` |
| 299 | `stopDownloads` |
| 328 | `refreshDownloadFolder` |
| 332 | `changeDownloadFolder` |
| 337 | `downloadItems` |
| 359 | `resumeDownloads` |
| 368 | `openDownloadFolder` |
| 372 | `jumpDownloadFailures` |
| 378 | `downloadModel` |
| 420 | `savePublishReview` |
| 571 | `savePublishDraftIntros` |
| 580 | `syncOpenReviewSheet` |
| 908 | `setState` |
| 995 | `refreshActivePublishJob` |
| 1056 | `host` |
| 1157 | `load` |
| 1265 | `refreshNativeState` |
| 1279 | `hostEvent` |
| 1349 | `refreshWorkspace` |
| 1384 | `receiveCaptureReadState` |
| 1389 | `refreshCaptureReadState` |
| 1426 | `refreshPublishView` |
| 1494 | `coverLoaded` |
| 1506 | `loadPreview` |
| 2059 | `setTraffic` |
| 2109 | `setPublishRowsChecked` |
| 2124 | `rowCartTargets` |
| 2157 | `saveNewCart` |
| 2860 | `loadRecentDiscards` |
| 2913 | `refreshDraftStorage` |
| 3066 | `chatState` |
| 3081 | `saveChat` |
| 3161 | `uploadShots` |
| 3254 | `refreshCommentSelection` |
| 4028 | `setPublishMode` |

### 筛选 / 列表与视图导航（36）

| 行号 | 方法 |
|---:|---|
| 144 | `workspaceFilterDay` |
| 181 | `openWithdrawal` |
| 244 | `openRecut` |
| 319 | `pickPubDay` |
| 400 | `restorePublishReview` |
| 596 | `addReviewMembers` |
| 606 | `reviewMarksFromAdd` |
| 660 | `reviewLeave` |
| 748 | `updateEmptyReviewDay` |
| 785 | `addMadeToPublishReview` |
| 816 | `prepareQihaoReview` |
| 1048 | `today` |
| 1051 | `addDays` |
| 1083 | `pickDraftDay` |
| 1104 | `finishDraftDay` |
| 1110 | `openDraftImport` |
| 1514 | `requestPreview` |
| 2031 | `togglePublishRowColumn` |
| 2039 | `togglePublishColumn` |
| 2106 | `selectedPublishRows` |
| 2129 | `cartSelections` |
| 2186 | `cartGroups` |
| 2196 | `cartGroupStatus` |
| 2210 | `chooseGroupCart` |
| 2714 | `accountGroupsFor` |
| 2819 | `openPublishPanel` |
| 2845 | `discardSelected` |
| 3094 | `openChat` |
| 3235 | `selectionFor` |
| 3286 | `retryCommentSelection` |
| 3397 | `showPublishRun` |
| 3448 | `openConfirmAbsent` |
| 3457 | `openSheetAbsent` |
| 3830 | `showWorkspacePreview` |
| 3885 | `openPublishingSheet` |
| 4075 | `itemTab` |

### 下载 / 文件夹与媒体（8）

| 行号 | 方法 |
|---:|---|
| 1488 | `queueCovers` |
| 1501 | `coverFailed` |
| 1636 | `chooseFolder` |
| 1782 | `registerFiles` |
| 1894 | `addFolder` |
| 3294 | `recoverUnstartedRecords` |
| 3302 | `recoverPublishingRecords` |
| 3813 | `renameFinishedFolders` |

### 发布单 / 草稿与粘贴解析（53）

| 行号 | 方法 |
|---:|---|
| 412 | `markExistingPublishMembers` |
| 457 | `readPublishDraft` |
| 475 | `applyPublishDraft` |
| 501 | `draftChanges` |
| 507 | `queuePublishDraft` |
| 558 | `acceptPublishDrafts` |
| 638 | `removePublishMembers` |
| 813 | `canPublishQihaoRow` |
| 849 | `publishTiming` |
| 856 | `qihaoPublishTimes` |
| 987 | `rememberPublishJob` |
| 1119 | `motionCardRows` |
| 1406 | `automaticPublishRecords` |
| 1588 | `waitForRowMetadata` |
| 1968 | `publishDescription` |
| 1971 | `publishOriginal` |
| 1982 | `publishColumnValue` |
| 1987 | `publishRowSignature` |
| 1993 | `animatePublishRow` |
| 2003 | `flashPublishHint` |
| 2007 | `changePublishColumn` |
| 2083 | `publishRows` |
| 2087 | `trafficPasteRows` |
| 2145 | `chooseRowCart` |
| 2214 | `applyPublishPaste` |
| 2490 | `preparePublishPaste` |
| 2496 | `choosePublishPasteSource` |
| 2504 | `clearPublishPasteUndo` |
| 2508 | `snapshotPublishPasteRow` |
| 2515 | `undoPublishPaste` |
| 2709 | `clearPublishPasteNote` |
| 2723 | `publishAccountNames` |
| 2918 | `reimportDraft` |
| 2940 | `isDraftCleaned` |
| 2943 | `importDrafts` |
| 3247 | `rememberCommentBatch` |
| 3352 | `restorePublishProgress` |
| 3401 | `completePublishRun` |
| 3404 | `controlPublish` |
| 3425 | `undoPublishRow` |
| 3480 | `retryFailedPublish` |
| 3519 | `publish` |
| 3682 | `performPublishJob` |
| 3907 | `appendPublishRows` |
| 3925 | `newRepeatRow` |
| 3930 | `repeatPublishRow` |
| 3948 | `removeRepeatRow` |
| 3961 | `removePublishRow` |
| 3971 | `confirmPublishRemoval` |
| 4013 | `removeOriginalPublishRow` |
| 4022 | `editPublishTime` |
| 4033 | `reschedule` |
| 4041 | `automaticPublishTimes` |

### 剪辑 / 撤片 / 重剪与分发（3）

| 行号 | 方法 |
|---:|---|
| 187 | `confirmWithdrawal` |
| 194 | `completedEditing` |
| 250 | `confirmRecut` |

### 渲染 / 提示与交互（6）

| 行号 | 方法 |
|---:|---|
| 200 | `confirmDuplicates` |
| 1372 | `captureHint` |
| 3463 | `confirmAbsent` |
| 4001 | `confirmTakeOutAll` |
| 4051 | `scanLabel` |
| 4078 | `renderVals` |

### 其他（45）

| 行号 | 方法 |
|---:|---|
| 304 | `trackDateCompletions` |
| 1044 | `now` |
| 1114 | `clearCardScans` |
| 1129 | `trackCardScans` |
| 1324 | `start` |
| 1457 | `stop` |
| 1595 | `recognizeProduct` |
| 1750 | `duration` |
| 1757 | `references` |
| 1806 | `clearSubmitResult` |
| 1809 | `bindSubmitted` |
| 1827 | `submit` |
| 2066 | `canChooseCart` |
| 2069 | `productLinkFor` |
| 2080 | `sameProduct` |
| 2120 | `cartChoicesFor` |
| 2138 | `applyCarts` |
| 2720 | `productWord` |
| 2727 | `productHistory` |
| 2748 | `productShortName` |
| 2753 | `chooseProduct` |
| 2763 | `fillSameName` |
| 2780 | `undoProductFill` |
| 2796 | `accountBatches` |
| 2823 | `applyAccountBatches` |
| 2833 | `undoAccountBatches` |
| 2883 | `say` |
| 2887 | `restoreDiscards` |
| 3010 | `exported` |
| 3030 | `receiveExportChoices` |
| 3036 | `recognizeExports` |
| 3048 | `dropExports` |
| 3053 | `chooseExport` |
| 3104 | `chatAction` |
| 3123 | `generate` |
| 3136 | `genPatch` |
| 3140 | `reviseSay` |
| 3196 | `mockShots` |
| 3205 | `externalHot` |
| 3242 | `commentBatches` |
| 3781 | `finish` |
| 3823 | `renameSuffix` |
| 3922 | `repeatMetadataFrom` |
| 3994 | `takeOutAllIds` |
| 4055 | `resubmitReturned` |
