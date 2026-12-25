import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';

const digest = data => createHash('sha256').update(data).digest('hex');
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function check(value) {
  if (!value) throw Error('交件和清单对不上');
}
async function bytes(path) {
  const info = await lstat(path);
  check(info.isFile() && info.size <= 8 * 1024 * 1024);
  return readFile(path);
}
const json = data => JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
async function optionalJson(path) {
  try { return json(await bytes(path)); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

const cacheVersion = 1;

export async function loadCompletionCache(path) {
  let cache;
  try { cache = json(await readFile(path)); }
  catch (err) {
    if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
  }
  const entries = new Map();
  if (cache?.version !== cacheVersion || !cache.entries || typeof cache.entries !== 'object' || Array.isArray(cache.entries)) return entries;
  for (const [taskId, entry] of Object.entries(cache.entries)) {
    if (!sha(entry?.locationSha256) || typeof entry.statusUpdatedAt !== 'string' || !Number.isFinite(Date.parse(entry.statusUpdatedAt)) || !entry.result) continue;
    const {kind,batchId,userId,requestedAt,completedAt,runId,manifestSha256} = entry.result;
    if (!['draft','video'].includes(kind) || ![batchId,userId,runId].every(v => typeof v === 'string' && v.length) ||
      !Number.isSafeInteger(requestedAt) || !Number.isSafeInteger(completedAt) || completedAt < requestedAt || !sha(manifestSha256)) continue;
    entries.set(taskId, {locationSha256:entry.locationSha256,statusUpdatedAt:entry.statusUpdatedAt,
      result:{kind,batchId,userId,requestedAt,completedAt,runId,manifestSha256}});
  }
  return entries;
}

export async function saveCompletionCache(path, entries) {
  await mkdir(dirname(path), {recursive:true});
  const temporary = `${path}.${randomUUID()}.tmp`;
  let written = false;
  try {
    await writeFile(temporary, JSON.stringify({version:cacheVersion,entries:Object.fromEntries(entries)}), {flag:'wx',mode:0o600,flush:true});
    written = true;
    await rename(temporary, path);
  } catch (err) {
    if (written || err.code !== 'EEXIST') await unlink(temporary).catch(() => {});
    throw err;
  }
}

export function completionCacheEntry(itemDir,status,result) {
  if (typeof status.updatedAt !== 'string' || !Number.isFinite(Date.parse(status.updatedAt)) || typeof result.userId !== 'string') return;
  return {locationSha256:digest(itemDir),statusUpdatedAt:status.updatedAt,result};
}

async function checkFiles(directory, manifest) {
  const video = manifest.kind === 'video';
  let entries;
  if (video) {
    check(Number.isFinite(manifest.durationSec) && manifest.durationSec > 0 &&
      (manifest.coverFrames==null || Number.isInteger(manifest.coverFrames) && manifest.coverFrames>=0 && manifest.coverFrames<=30) && manifest.files?.video?.name === 'video.mp4' && manifest.files?.cover?.name === 'cover.jpg');
    entries = [manifest.files.video, manifest.files.cover].map(f => ({...f, path:f.name}));
  } else {
    check((manifest.kind == null || manifest.kind === 'draft') && manifest.verification?.resourceHashes === true);
    entries = manifest.files;
    check(Array.isArray(entries) && Array.isArray(manifest.directories) && entries.length >= 2 && entries.length + manifest.directories.length <= 20000);
    check(['draft_content.json','draft_meta_info.json'].every(name => entries.some(f => f.path === name)));
  }
  const dirs = new Set([directory]), names = new Set();
  function relativeParts(name) {
    const parts = name.split('/');
    check(parts.every(part => part && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/.test(part) && !/[. ]$/.test(part)));
    return parts;
  }
  async function checkedDirectory(parts) {
    let path = directory;
    for (const part of parts) {
      path = join(path,part);
      if (!dirs.has(path)) { check((await lstat(path)).isDirectory()); dirs.add(path); }
    }
    return path;
  }
  if (!video) for (const dir of manifest.directories) await checkedDirectory(relativeParts(dir));
  for (const file of entries) {
    check(sha(file.sha256) && Number.isSafeInteger(file.bytes) && file.bytes >= (video ? 1 : 0));
    const parts = relativeParts(file.path);
    check(!names.has(file.path.toLowerCase()));
    names.add(file.path.toLowerCase());
    const path = await checkedDirectory(parts.slice(0,-1));
    const info = await lstat(join(path,parts.at(-1)));
    check(info.isFile() && info.size === file.bytes);
  }
  return video ? 'video' : 'draft';
}

// Status alone is insufficient. Inspect only the current making tasks, without reading the media payloads.
export async function readCompletion(root,batchDir,itemDir,batchId,taskId,status,cached) {
  const delivery = join(itemDir,'delivery');
  check((await lstat(delivery)).isDirectory());
  const manifestPath = join(delivery,'manifest.json'), raw = await bytes(manifestPath);
  const manifestSha256 = digest(raw);
  if (cached?.statusUpdatedAt === status.updatedAt && cached?.result.manifestSha256 === manifestSha256 &&
    cached.result.batchId === batchId && cached.locationSha256 === digest(itemDir)) return cached.result;
  const manifest = json(raw);
  const request = json(await bytes(join(itemDir,'request.json'))), batch = json(await bytes(join(batchDir,'batch.json')));
  const match = json(await bytes(join(itemDir,'match.json')));
  check(batch.id === batchId && request.batchId === batchId && request.id === taskId && request.senderId && batch.senderId === request.senderId);
  check(match.taskId === taskId && match.batchId === batchId && match.senderId === request.senderId && request.assets?.[0]?.id &&
    match.videoId === request.assets[0].id && sha(match.videoSha256) && match.videoSha256 === request.assets[0].sha256);
  check(manifest.schemaVersion === 1 && manifest.taskId === taskId && manifest.title && manifest.title === request.title && typeof manifest.runId === 'string' && manifest.runId.length > 0);
  const kind = await checkFiles(delivery,manifest);
  const concurrent = await optionalJson(join(itemDir,'.concurrent-claim.json'));
  if (concurrent || kind === 'video') {
    const receipt = concurrent?.receipt, claim = concurrent?.claim;
    check(concurrent?.schemaVersion === 1 && concurrent.status === 'completed' && concurrent.revoked === false && receipt?.completed === true &&
      receipt.taskId === taskId && receipt.runId === manifest.runId && receipt.manifestSha256 === manifestSha256 &&
      Number.isSafeInteger(receipt.attempt) && receipt.attempt >= 1 && ['taskId','runId','attempt','workerId','instanceId'].every(k => receipt[k] && receipt[k] === claim?.[k]));
  }
  const catalog = join(root,'公共草稿');
  let catalogExists = true;
  try { check((await lstat(catalog)).isDirectory()); } catch (err) { if (err.code !== 'ENOENT') throw err; catalogExists = false; }
  const entry = catalogExists ? await optionalJson(join(catalog,taskId+'.json')) : undefined;
  if (entry) check(entry.schemaVersion === 1 && entry.taskId === taskId && entry.title === manifest.title && entry.runId === manifest.runId && entry.manifestSha256 === manifestSha256);
  const final = json(await bytes(join(itemDir,'status.json')));
  check(final.status === status.status && final.state === status.state && final.updatedAt === status.updatedAt && !final.cancellation &&
    digest(await bytes(manifestPath)) === manifestSha256);
  const completedAt = Date.parse(concurrent?.receipt.completedAt ?? status.updatedAt), requestedAt = Date.parse(request.createdAt);
  check(Number.isSafeInteger(requestedAt) && Number.isSafeInteger(completedAt) && completedAt >= requestedAt);
  return {kind,batchId,userId:request.senderId,requestedAt,completedAt,runId:manifest.runId,manifestSha256};
}
