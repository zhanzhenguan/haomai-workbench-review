export const workspacePreviewMigration={
  version:48,
  name:'clear_draft_preview_requests',
  sql:`UPDATE videos SET preview_requested_at=NULL WHERE status='in_jianying';`,
};
