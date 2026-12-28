import Database from 'better-sqlite3';
import {parentPort,workerData} from 'node:worker_threads';
import {getUser} from '../../auth/auth.js';
import {getDashboard} from './dashboard-service.js';
import {getTeam} from '../staff/staff-team.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';
import type {DashboardReadJob,DashboardReadResult,DashboardWorkerOptions} from './dashboard-workers.js';

const {file,config}=workerData as DashboardWorkerOptions;
const db=new Database(file,{readonly:true,fileMustExist:true});
db.pragma('query_only = ON');
db.pragma('busy_timeout = 5000');

const read=db.transaction((job:DashboardReadJob):DashboardReadResult|undefined=>{
  const revision=workspaceScopeVersions(db,'shared',[''])[0];
  const actor=getUser(db,job.actorId);
  if(!actor||actor.status!=='active')return undefined;
  const data=job.kind==='dashboard'
    ?getDashboard(db,config,actor,job.at,job.period)
    :getTeam(db,config,actor,job.at,job.period);
  return {revision,data};
});

parentPort!.on('message',(job:DashboardReadJob)=>{
  try{parentPort!.postMessage({result:read.deferred(job)});}
  catch{parentPort!.postMessage({result:undefined});}
});
parentPort!.postMessage({ready:true});
