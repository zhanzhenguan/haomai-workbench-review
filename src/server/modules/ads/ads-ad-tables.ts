import {permissionFlags} from '../../auth/permission-flags.js';

export const adTables = {
  days: permissionFlags.isolateDemo ? 'scoped_ad_video_days' : 'ad_video_days',
  snapshots: permissionFlags.isolateDemo ? 'scoped_ad_video_snaps' : 'ad_video_snaps',
  accounts: permissionFlags.isolateDemo ? 'scoped_ad_accounts' : 'ad_accounts',
  log: permissionFlags.isolateDemo ? 'scoped_ad_read_log' : 'ad_read_log',
} as const;
