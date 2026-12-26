import type { LedgerDatabase } from '../db.js';

const omitted = new Set([
  'chats', 'links', 'descriptions', 'pendingrecords', 'knownfiles', 'config',
  'filekey', 'folderref', 'filepath', 'localfile', 'draftfolder', 'machinename', 'machineid', 'hardwareid', 'computerid', 'libraryroot', 'clientid', 'clients', 'cookie', 'cookies',
  'authorization', 'apikey', 'accesskey', 'privatekey', 'signingkey', 'signature',
  'qak', 'signin', 'credential', 'credentials', 'sid', 'did', 'csrf',
  'constructor', 'prototype', 'proto',
]);

function privateField(key: string) {
  const name = key.normalize('NFKC').replace(/[\s_.-]/gu, '').toLowerCase();
  return omitted.has(name) || /phone|mobile|telephone|device|session|token|password|secret|手机|电话|设备(?:号|编号|id|标识)|机器码|会话|令牌|登录凭证/u.test(name)
    || /(?:local|draft|user|home|cache|project|absolute|desktop|jianying|folder)(?:path|dir|directory|root)/u.test(name);
}

// Strings can be filenames, copy, URLs or dynamic JSON keys. Server media URLs stay usable.
const localPaths = [
  /(?:^|[^a-z0-9])[a-z]:[\\/]|\\\\|(?:^|[^:\w])\/\/[^/\s]+\//iu, // drive letters and network shares
  /file:\s*\/|haomai-(?:video|make|extract|draft|file):|~[\\/]/iu,
  /%(?:userprofile|appdata|localappdata|homedrive|homepath|temp)%|\$(?:HOME|USERPROFILE)\b/iu,
  /(?:^|[^\w])\/(?:users|home|root|mnt|volumes|var\/folders|private\/var|tmp|opt|usr|etc|media)\//iu,
  /\b(?:AppData|UserProfile|JianyingPro|CapCut)[\\/]|(?:^|[^\w:/])users[\\/]/iu,
  /(?:JianyingPro Drafts|CapCut Drafts|com\.lveditor\.draft|剪映草稿)[\\/]|[\\/]draft_(?:content|meta_info)\.json/iu,
];
const mobileNumber = /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d[-\s]?(?:\d{4}|\*{4})[-\s]?\d{4}(?!\d)/u;
// Business UUIDs can contain eleven coincidental digits, including inside a media URL.
const uuidInText = /\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/giu;
const credentials = [
  /\bBearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/iu,
  /(?:token|session(?:[_-]?id)?|device[_-]?id|cookie|csrf|password|secret|authorization|手机号|设备号|会话|令牌)["'\s]*[:=：]/iu,
  /(?:q-ak|q-signature|q-sign-time|x-(?:amz|goog)-(?:signature|credential)|auth[_-]key|signature)["'\s]*[:=：]/iu,
  /(?<![\w-])[a-z\d_-]{43}(?![\w-])/iu, // the standalone base64url form issued by createSession
];

export function privateText(text: string, identifiers: readonly string[] = []) {
  // Encoded and mixed-encoded paths also occur inside URLs pasted into descriptions.
  let decoded = text.normalize('NFKC');
  for (let level = 0; level < 2 && /%[a-f\d]{2}/iu.test(decoded); level++) {
    decoded = decoded.replace(/(?:%[a-f\d]{2})+/giu, run => {
      try { return decodeURIComponent(run); } catch { return run; }
    });
  }
  const phone = mobileNumber.test(decoded) && mobileNumber.test(decoded.replace(uuidInText, ' '));
  return phone || localPaths.some(pattern => pattern.test(decoded))
    || credentials.some(pattern => pattern.test(decoded))
    || identifiers.some(id => id.length < 4 ? decoded === id : decoded.includes(id));
}

export function filterStaffSnapshot(db: LedgerDatabase, targetId: string, snapshot: unknown) {
  // The DB stores session digests. Only opaque device/client/session identifiers are relevant
  // alongside the contact number, because free text can repeat them under an otherwise public key.
  const identifiers = db.prepare(
    "SELECT phone FROM users WHERE id=@id UNION SELECT device_id FROM clients WHERE user_id=@id UNION SELECT id FROM clients WHERE user_id=@id " +
    "UNION SELECT device_id FROM sessions WHERE user_id=@id AND device_id IS NOT NULL " +
    "UNION SELECT id FROM sessions WHERE user_id=@id",
  ).pluck().all({ id: targetId }).filter(Boolean) as string[];

  function clean(value: unknown): unknown {
    if (typeof value === 'string' || typeof value === 'number') {
      return privateText(String(value), identifiers) ? undefined : value;
    }
    if (Array.isArray(value)) return value.map(clean).filter(item => item !== undefined);
    if (value !== null && typeof value === 'object') {
      const fields: [string, unknown][] = [];
      for (const [key, item] of Object.entries(value)) {
        if (privateField(key) || privateText(key, identifiers)) continue;
        const cleaned = clean(item);
        if (cleaned !== undefined) fields.push([key, cleaned]);
      }
      return Object.fromEntries(fields);
    }
    return value;
  }
  return clean(snapshot);
}
