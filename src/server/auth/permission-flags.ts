// Read at process startup so migration decisions and request handlers use the same settings.
export const permissionFlags = {
  trustedReports: process.env.HAOMAI_TRUSTED_ACCOUNT_REPORTS === '1',
  freezeUploads: process.env.HAOMAI_FREEZE_UPLOADS === '1',
  isolateDemo: process.env.HAOMAI_ISOLATE_DEMO_DATA === '1',
} as const;

export const isolatedSql = (sql: string) => permissionFlags.isolateDemo ? sql : '';
export const isolatedParams = (...params: (number | string | null)[]) => permissionFlags.isolateDemo ? params : [];
