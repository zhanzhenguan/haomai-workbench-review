import {parentPort,workerData} from 'node:worker_threads';
import {fillBackupStaging} from './ops-backup-files.js';

// 夜间备份的重活（复制媒体、算校验、查库完整性）在这里做，主线程照常接请求。
const {dataDir,staging,createdAt}=workerData as {dataDir:string;staging:string;createdAt:string};
try{parentPort!.postMessage({files:fillBackupStaging(dataDir,staging,createdAt)});}
catch(e){parentPort!.postMessage({error:e instanceof Error?e.message:String(e)});}
