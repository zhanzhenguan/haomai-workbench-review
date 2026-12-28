import type {LedgerDatabase} from '../../db.js';
import type {WorkspaceFilterData} from '../../../shared/workspace/workspace.js';
import {categories} from '../benchmark/benchmark-service.js';
import {folderFileStem} from '../../../shared/workspace/folder-label.js';

type LibraryTalentRow = {
  id: string;
  name: string;
  alias: string | null;
  deleted_at: number | null;
  image: string | null;
};

type AccountRow = {
  id: string;
  name: string;
  talent_id: string | null;
};

type MakeJobTalentRow = {
  id: string;
  talent_id: string | null;
  talent: string | null;
};

type ResolvedTalent = {
  id: string;
  name: string;
  image: string | null;
};

export type WorkspaceFilterItemSource = {
  filename?: string | null;
  talentId?: unknown;
  talent?: unknown;
  makeJobId?: unknown;
  qihaoTalentId?: unknown;
};

type WorkspaceItemLike = {
  id: string;
  accountId?: string | null;
  repeatSourceOnly?: boolean;
  sourceVideoId?: string;
  talentId?: string;
};

const normalize = (value: string) =>
  value.normalize('NFKC').trim().toLowerCase().replace(/\s*[‐‑‒–—﹘﹣－-]\s*/gu, '-');

const normalizeFilename = (value: string) => normalize(folderFileStem(value));

const nonEmptyString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

function uniqueTalent(matches: readonly LibraryTalentRow[]): LibraryTalentRow | undefined {
  const byId = new Map(matches.map(talent => [talent.id, talent]));
  if (byId.size === 1) return byId.values().next().value;
  const active = [...byId.values()].filter(talent => talent.deleted_at === null);
  return active.length === 1 ? active[0] : undefined;
}

export function attachWorkspaceFilterData(
  db: LedgerDatabase,
  input: {
    demo: number;
    items: WorkspaceItemLike[];
    publishRepeats: WorkspaceItemLike[];
    sourcesByVideoId: ReadonlyMap<string, WorkspaceFilterItemSource>;
    signAvatar?: (image: string) => string;
  },
): WorkspaceFilterData {
  const {demo, items, publishRepeats, sourcesByVideoId, signAvatar} = input;

  const libraryTalents = db.prepare(`
    SELECT t.id, t.name, t.deleted_at,
      json_extract(s.active_json, '$.talent') alias,
      COALESCE(o.avatar_key, o.thumb_key) image
    FROM library_talents t
    LEFT JOIN style_layers s ON s.demo=t.demo AND s.layer='talent' AND s.layer_id=t.id
    LEFT JOIN library_outfits o ON o.id=COALESCE(
      (SELECT id FROM library_outfits WHERE id=t.default_outfit_id AND deleted_at IS NULL AND talent_id=t.id),
      (SELECT id FROM library_outfits WHERE talent_id=t.id AND deleted_at IS NULL ORDER BY sort, created_at, id LIMIT 1))
    WHERE t.demo=?
  `).all(demo) as LibraryTalentRow[];
  const talentsById = new Map(libraryTalents.map(talent => [talent.id, talent]));

  // Start from library_talents (tiny) and seek audit_logs via publication_review_audit(target_id, action, created_at).
  const historical = db.prepare(`
    SELECT t.id, json_extract(a.changes_json, '$.formerName') name
    FROM library_talents t
    CROSS JOIN audit_logs a ON a.target_id=t.id AND a.action='library_talent_update'
    WHERE t.demo=? AND json_type(a.changes_json, '$.formerName')='text'
  `).all(demo) as {id: string; name: string}[];
  const formerNames = new Map<string, string[]>();
  for (const row of historical) {
    let list = formerNames.get(row.id);
    if (!list) {
      list = [];
      formerNames.set(row.id, list);
    }
    list.push(row.name);
  }

  const byName = new Map<string, LibraryTalentRow[]>();
  const knownNames: {name: string; talent: LibraryTalentRow}[] = [];
  for (const talent of libraryTalents) {
    const aliases = [...new Set(
      [talent.name, talent.alias, ...(formerNames.get(talent.id) ?? [])]
        .filter((value): value is string => typeof value === 'string')
        .map(normalize)
        .filter(Boolean),
    )];
    for (const alias of aliases) {
      let bucket = byName.get(alias);
      if (!bucket) {
        bucket = [];
        byName.set(alias, bucket);
      }
      bucket.push(talent);
      knownNames.push({name: alias, talent});
    }
  }
  knownNames.sort((a, b) => b.name.length - a.name.length);

  const filterAccountIds = [...new Set(
    [...items, ...publishRepeats].map(item => item.accountId).filter((id): id is string => !!id),
  )];
  const accountRows = filterAccountIds.length ? db.prepare(`
    SELECT a.id, a.name, a.talent_id
    FROM json_each(?) ids
    JOIN accounts a ON a.id=ids.value
    WHERE a.demo=?
    ORDER BY a.rowid
  `).all(JSON.stringify(filterAccountIds), demo) as AccountRow[] : [];
  const accountById = new Map(accountRows.map(account => [account.id, account]));

  const makeJobIds = [...new Set(
    [...sourcesByVideoId.values()].map(src => nonEmptyString(src.makeJobId)).filter(Boolean),
  )];
  const makeJobRows = makeJobIds.length ? db.prepare(`
    SELECT m.id, m.talent_id, m.talent
    FROM json_each(?) ids
    JOIN make_jobs m ON m.id=ids.value
    WHERE m.demo=?
  `).all(JSON.stringify(makeJobIds), demo) as MakeJobTalentRow[] : [];
  const makeJobById = new Map(makeJobRows.map(job => [job.id, job]));

  const resolveByName = (rawName: string): ResolvedTalent | undefined => {
    const trimmed = rawName.normalize('NFKC').trim();
    const key = normalize(trimmed);
    if (!key) return undefined;
    const matched = uniqueTalent(byName.get(key) ?? []);
    if (matched) return {id: matched.id, name: matched.name, image: matched.image};
    return {id: 'name:' + key, name: trimmed, image: null};
  };

  const resolveByFilename = (filename: string): ResolvedTalent | undefined => {
    const normFile = normalizeFilename(filename);
    if (!normFile) return undefined;
    const matched = knownNames.filter(entry => normFile === entry.name || normFile.startsWith(entry.name + '-'));
    if (!matched.length) return undefined;
    const longest = matched[0].name.length;
    const best = uniqueTalent(matched.filter(entry => entry.name.length === longest).map(entry => entry.talent));
    return best ? {id: best.id, name: best.name, image: best.image} : undefined;
  };

  const resolveForItem = (
    accountId: string | null | undefined,
    source?: WorkspaceFilterItemSource,
  ): ResolvedTalent | undefined => {
    const account = accountId ? accountById.get(accountId) : undefined;
    const accountTalent = account?.talent_id ? talentsById.get(account.talent_id) : undefined;
    // If already assigned to an account bound to an active talent, follow the account's talent
    // so account sub-filters under that talent stay consistent with the card list.
    if (accountTalent && accountTalent.deleted_at === null) {
      return {id: accountTalent.id, name: accountTalent.name, image: accountTalent.image};
    }

    const makeJobId = nonEmptyString(source?.makeJobId);
    const makeJob = makeJobId ? makeJobById.get(makeJobId) : undefined;

    for (const id of [makeJob?.talent_id, nonEmptyString(source?.talentId), nonEmptyString(source?.qihaoTalentId)]) {
      if (!id) continue;
      const matched = talentsById.get(id);
      if (matched) return {id: matched.id, name: matched.name, image: matched.image};
    }

    for (const rawName of [nonEmptyString(source?.talent), nonEmptyString(makeJob?.talent)]) {
      if (!rawName) continue;
      const matched = resolveByName(rawName);
      if (matched) return matched;
    }

    if (source?.filename) {
      const matched = resolveByFilename(source.filename);
      if (matched) return matched;
    }

    if (accountTalent) {
      return {id: accountTalent.id, name: accountTalent.name, image: accountTalent.image};
    }
    return undefined;
  };

  const usedTalents = new Map<string, ResolvedTalent>();
  const registerTalent = (talent: ResolvedTalent | undefined) => {
    if (talent && !usedTalents.has(talent.id)) usedTalents.set(talent.id, talent);
  };

  for (const item of items) {
    const resolved = resolveForItem(item.accountId, sourcesByVideoId.get(item.id));
    if (resolved) {
      item.talentId = resolved.id;
      if (!item.repeatSourceOnly) registerTalent(resolved);
    }
  }
  for (const repeat of publishRepeats) {
    const source = repeat.sourceVideoId ? sourcesByVideoId.get(repeat.sourceVideoId) : undefined;
    const resolved = resolveForItem(repeat.accountId, source);
    if (resolved) {
      repeat.talentId = resolved.id;
      registerTalent(resolved);
    } else {
      delete repeat.talentId;
    }
  }

  const avatarOf = (image: string | null | undefined) => (image && signAvatar ? signAvatar(image) : undefined);
  const accounts: WorkspaceFilterData['accounts'] = accountRows.map(account => {
    const talent = account.talent_id ? talentsById.get(account.talent_id) : undefined;
    const activeTalent = talent && talent.deleted_at === null ? talent : undefined;
    if (activeTalent) registerTalent({id: activeTalent.id, name: activeTalent.name, image: activeTalent.image});
    const avatar = avatarOf(activeTalent?.image);
    return {
      id: account.id,
      name: account.name,
      talentId: activeTalent?.id ?? null,
      talentName: activeTalent?.name ?? null,
      ...(avatar ? {avatar} : {}),
    };
  });

  const talents: NonNullable<WorkspaceFilterData['talents']> = [...usedTalents.values()].map(talent => {
    const avatar = avatarOf(talent.image);
    return {id: talent.id, name: talent.name, ...(avatar ? {avatar} : {})};
  });

  return {
    accounts,
    talents,
    categories: categories(db),
  };
}
