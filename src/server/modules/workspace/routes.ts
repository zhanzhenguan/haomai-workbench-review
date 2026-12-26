import {permissionFlags} from '../../auth/permission-flags.js';
import {workspaceDeliveries} from './workspace-delivery.js';
import {attachWorkspaceFilterData,type WorkspaceFilterItemSource} from './workspace-filter-data.js';
import {workspaceEditingQueue} from './workspace-editing-queue.js';
import {readReviewMarks,saveReviewMarks} from '../review/review-marks.js';
import {publishDraftPatch,type PublishDraft} from '../../../shared/publish/publish-draft.js';
import {libraryProduct} from '../library/library-domain.js';
import {readClonePriceReview} from '../clone/clone-price-review.js';
import {rewriteCloneLines,sourceLines as cloneSourceLines} from '../clone/clone-lines.js';
import {perfEnabled} from '../perf/perf.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {accountUserSql,isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import { aliasLooksWrong } from "../../../shared/workspace/product-word.js";
import {dedupFileProduct} from '../../../shared/workspace/product-guess.js';
import {sameProduct} from '../../../shared/product-names.js';
import { refreshCommentSelectionHabit } from '../../utils/comment-selection.js';
import type { FastifyInstance, FastifyRequest } from "fastify";
import {videoDataRewriteSource} from '../video/video-data.js';
import { randomUUID, createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ApiError, audit, DAY, getUser, type UserRow } from "../../auth/auth.js";
import type { LedgerDatabase } from "../../db.js";
import {digitalHumanEnabled,videoPreviewEnabled,type Config} from "../../infra/config.js";
import {signStableImage,signVideoPlay,videoPreviewLookup} from '../video/video-preview-storage.js';
import { dayStart } from "../dashboard/dashboard.js";
import {groupHotRanking, hotRanking, hotThreshold, hotPreviewLookup, requestHotPreviews, visibleHot} from '../hot/hot-ranking.js';
import {registerHotRemovals} from '../hot/hot-removals.js';
import { projectVideo, invalidateChangedPreview } from "../ingest/ingest.js";
import {
  fileReference,
  type FolderRegistrationSkip,
  uuid,
  chatAction,
  modelResultAction,
  publishingPlan,
} from "../../../shared/workspace/workspace.js";
import { MockEditorialProvider, checkDraft, type Draft } from "../ai/editorial.js";
import { RelayClient,memberAiFailure } from "../ai/ai-client.js";
import { AiSettingsStore, beijingDay } from "../ai/ai-settings.js";
import { RelayEditorialProvider, productOutput, withImages } from "../ai/relay-editorial.js";
import { PRODUCT } from "../ai/editorial-prompts.js";
import {editorialProduct,submitProduct} from '../../../shared/editorial-product.js';
import {assertQihaoRegistration,checkQihaoPublish,registerQihaoMade} from '../qihao/qihao.js';
import {NativeModelRequired,requireAiBridge,requireNativeAiRequest,type NativeAiOperation} from '../ai/native-ai.js';

import { eventBatch } from "../../../shared/workspace/ingest.js";
import { productLink } from "../../../shared/publish/publication.js";
import {publishingAccount,publishingAccounts,currentStatsAccountIds} from '../publish/publish-accounts.js';
import {beginPublishAttempt,preparePublish,recheckPublishIntro,missingPublishIntroObject,recoverPublishAttempt,failUnstarted,recoverNeverPrepared,publishIntroMismatch,hasRemotePrepare,introDeviceSupports,introUnavailable,failPublishIntro,failPublishPreflight,hasQihaoPublishSession} from '../publish/publish-start.js';
import {publishScheduleProblem} from '../../../shared/publish-schedule.js';
import {failedNeedsReview,platformIdentityAvailable} from '../publish/publication-capture.js';
import {canConfirmAbsent,captureCheckProblem,confirmAbsent,legacyCaptureDevice,recordCaptureCheck,captureAccountRead,publicationAutoCheck} from '../publish/publication-review.js';
import {titledVideos} from '../video/video-names.js';
import {folderFileStem, workspaceVideoLabels} from '../../../shared/workspace/folder-label.js';
import {workspacePublishDay} from '../publish/publish-day.js';
import {editableRepeat,ownedRepeat,repeatCreation,repeatPublishLock,updateRepeatMetadata,workspaceRepeats} from '../publish/publish-repeats.js';
import {benchmarkRow} from '../benchmark/benchmark-domain.js';
import {workspacePoll} from './workspace-poll.js';
import {workspaceCatalogKeys,workspaceIntroKeys,workspaceQihaoSlotRef,workspaceRevisionReader} from './workspace-revisions.js';
import {introEnabled,introPayload,introList,introTalentPortrait,rankIntroChoices,suggestIntro,findIntro,requireSelectableIntro,recordIntroUse,introClientVersion} from '../intro/intros.js';
import {introProductCatalog} from '../intro/intro-products.js';
import {fixedIntroForVideo,introAllowed,introTalentError,introTalentResolver} from '../intro/intro-talent.js';
import {INTRO_ERRORS,WORKSPACE_INTRO_BATCH_SIZE,introError,supportsIntro,type IntroContextResult} from '../../../shared/intro.js';

import { registerWorkspacePart1 } from './routes-part1.js';
import { registerWorkspacePart2 } from './routes-part2.js';
import { registerWorkspacePart3 } from './routes-part3.js';
import { registerWorkspacePart4 } from './routes-part4.js';
import { registerWorkspacePart5 } from './routes-part5.js';
import { Guard } from './domain.js';
export function registerWorkspace(
  app: FastifyInstance,
  db: LedgerDatabase,
  config: Config,
  now: () => number,
  auth: Guard,
  relayClient?: RelayClient,
) {
  const ai = relayClient || new RelayClient(new AiSettingsStore(db,config,now));
  const log = (
    u: UserRow,
    action: string,
    target: string | null,
    detail: unknown = {},
  ) => {
    if (u.role === "admin") audit(db, u, action, target, detail, now());
  };
  const p1 = registerWorkspacePart1(app, db, config, now, auth, ai, log);
  registerWorkspacePart2(app, db, config, now, auth, ai, log, p1.workspaceFor, p1.serveCached);
  registerWorkspacePart3(app, db, config, now, auth, ai, log);
  const p4 = registerWorkspacePart4(app, db, config, now, auth, ai, log);
  registerWorkspacePart5(app, db, config, now, auth, ai, log, p4.jobDto);
}
