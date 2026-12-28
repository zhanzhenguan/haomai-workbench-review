import {editingItemTab} from '../../../shared/editing/editing-queue';
import {normalizedProductName} from '../../../shared/product-names';
import type {WorkspaceFilterData} from '../../../shared/workspace/workspace';
import type {DraftDate} from './draft-dates';

export const workspaceFilterTabs = [
  ['pub', '可以发'], ['reviewed', '已审'], ['jy', '剪映里'], ['make', '正在做'], ['done', '已发'],
] as const;
export const workspaceSources = {
  all: '全部', edit: '剪辑', digital: '数字人', dedup: '去重',
  remix: '混剪', clone: '复刻', folder: '文件夹',
} as const;
type Tab = typeof workspaceFilterTabs[number][0];
type Source = keyof typeof workspaceSources;
type VideoSource = Exclude<Source, 'all'>;
export const unassignedTalentId = '__unassigned__';
const unassignedTalentName = '未分达人';
type Item = {
  id: string; st: string; editingQueueState?: string; fileKey?: string; line?: string;
  fromFolder?: boolean; traffic?: boolean; file?: string; title?: string;
  product?: string; accountId?: string; account?: string; talentId?: string; img?: string; sel?: boolean;
};
export type WorkspaceFilter = {
  query: string; source: Source; traffic: boolean; talent: string; account: string; product: string;
};
export const emptyWorkspaceFilter: WorkspaceFilter = {
  query: '', source: 'all', traffic: false, talent: '', account: '', product: '',
};
const fields = Object.keys(emptyWorkspaceFilter) as (keyof WorkspaceFilter)[];
export const sameWorkspaceFilter = (a: WorkspaceFilter, b: WorkspaceFilter) =>
  fields.every(field => a[field] === b[field]);
export const isWorkspaceFilterActive = (filter: WorkspaceFilter) => !sameWorkspaceFilter(filter, emptyWorkspaceFilter);
export const isWorkspaceFilterTab = (tab: string): tab is Tab => workspaceFilterTabs.some(([key]) => key === tab);

export function workspaceSource(item: Item): VideoSource {
  if (item.fileKey?.startsWith('digital:')) return 'digital';
  if (item.line === 'dedup' || item.line === 'remix') return item.line;
  if (item.fileKey?.startsWith('make:')) return 'clone';
  if (item.fromFolder) return 'folder';
  return 'edit';
}

const storageKey = (userId: string) => 'haomai.workspace-filter.v1:' + userId;
export function readWorkspaceFilter(userId: string): WorkspaceFilter {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(userId)) || 'null');
    if (!value || typeof value !== 'object') return emptyWorkspaceFilter;
    const str = (input: unknown) => typeof input === 'string' ? input.trim() : '';
    return {
      query: str(value.query), source: Object.hasOwn(workspaceSources, value.source) ? value.source : 'all',
      traffic: value.traffic === true, talent: str(value.talent), account: str(value.account), product: str(value.product),
    };
  } catch {
    return emptyWorkspaceFilter;
  }
}
export function saveWorkspaceFilter(userId: string, filter: WorkspaceFilter) {
  try {
    if (isWorkspaceFilterActive(filter)) localStorage.setItem(storageKey(userId), JSON.stringify(filter));
    else localStorage.removeItem(storageKey(userId));
  } catch {
    // Filtering also works when browser storage is unavailable.
  }
}
export const clearWorkspaceSelection = <T extends Item>(items: T[]) =>
  items.some(item => item.sel) ? items.map(item => item.sel ? {...item, sel: false} : item) : items;

const normalize = (value?: string) => (value || '').toLowerCase();
type Account = {id: string; name: string; talent?: Talent};
type Talent = {id: string; name: string; avatar: string; accounts: Map<string, Account>};
type Row = {
  id: string; source: VideoSource; traffic: boolean; titles: string[];
  product: string; products: string[]; account?: Account; talent?: Talent; searchAccount: string; searchTalent: string;
};

function buildIndex(items: readonly Item[], labels: Map<string, string>, trafficTitles: Map<string, string>, data?: WorkspaceFilterData, reviewed?: ReadonlySet<string>) {
  const byTab: Record<Tab, Row[]> = {pub: [], reviewed: [], jy: [], make: [], done: []};
  const accountData = new Map(data?.accounts.map(account => [account.id, account]));
  const talentData = new Map((data?.talents || []).map(talent => [talent.id, talent]));
  const categories = new Map<string, string[]>();
  for (const category of data?.categories || []) {
    if (category.name === '待分类') continue;
    for (const product of category.products) {
      const key = normalizedProductName(product);
      categories.set(key, [...(categories.get(key) || []), category.name]);
    }
  }
  const talents = new Map<string, Talent>();
  const accounts = new Map<string, Account>();
  const ensureTalent = (id: string, name: string, avatar?: string, preferAvatar = false) => {
    let talent = talents.get(id);
    if (!talent) {
      talent = {id, name, avatar: avatar || talentData.get(id)?.avatar || '', accounts: new Map()};
      talents.set(id, talent);
    } else if (avatar && (preferAvatar || !talent.avatar)) {
      talent.avatar = avatar;
    }
    return talent;
  };
  for (const item of items) {
    const status = editingItemTab(item);
    const tab = status==='pub' && reviewed?.has(item.id) ? 'reviewed' : status;
    if (!isWorkspaceFilterTab(tab)) continue;
    const bound = accountData.get(item.accountId || '');
    let account = accounts.get(item.accountId || '');
    if (item.accountId && !account) {
      account = {id: item.accountId, name: bound?.name || item.account || ''};
      accounts.set(account.id, account);
      if (bound?.talentId && bound.talentName) {
        const talent = ensureTalent(bound.talentId, bound.talentName, bound.avatar, true);
        account.talent = talent;
        talent.accounts.set(account.id, account);
      }
    }
    let talent = account?.talent;
    if (!talent && item.talentId) {
      const meta = talentData.get(item.talentId);
      if (meta?.name) talent = ensureTalent(meta.id, meta.name, meta.avatar);
    }
    const product = item.product?.trim() || '';
    const products = product ? categories.get(normalizedProductName(product)) || [product] : [];
    byTab[tab].push({
      id: item.id, source: workspaceSource(item), traffic: !!item.traffic,
      titles: [trafficTitles.get(item.id), labels.get(item.id), item.title, item.file].filter(Boolean).map(normalize),
      product: normalize(product), products, account, talent,
      searchAccount: normalize(account?.name || item.account), searchTalent: normalize(talent?.name),
    });
  }
  return {byTab, talents, accounts};
}
type Index = ReturnType<typeof buildIndex>;
type Option = {id: string; name: string; count: number; avatar?: string};
export type WorkspaceSuggestion = Option & {kind: 'title' | 'talent' | 'account' | 'product'; talent?: string};

function increment(counts: Map<string, number>, id: string) {
  if (id) counts.set(id, (counts.get(id) || 0) + 1);
}

function derive(index: Index, filter: WorkspaceFilter) {
  const active = isWorkspaceFilterActive(filter), query = normalize(filter.query);
  const tabs = Object.fromEntries(workspaceFilterTabs.map(([tab]) => {
    const ids = new Set<string>();
    const sources = {all: 0, edit: 0, digital: 0, dedup: 0, remix: 0, clone: 0, folder: 0};
    const talentCounts = new Map<string, number>(), accountCounts = new Map<string, number>();
    const matchesTalent = (row: Row) => !filter.talent
      || (filter.talent === unassignedTalentId ? !row.talent : row.talent?.id === filter.talent);
    let traffic = 0, unassigned = 0;
    for (const row of index.byTab[tab]) {
      if (filter.product && !row.products.includes(filter.product)) continue;
      if (query && !row.titles.some(title => title.includes(query)) && !row.product.includes(query) &&
        !row.products.some(product => normalize(product).includes(query)) &&
        !row.searchTalent.includes(query) && !row.searchAccount.includes(query)) continue;
      const sourceMatches = filter.source === 'all' || row.source === filter.source;
      const accountMatches = !filter.account || row.account?.id === filter.account;
      const trafficMatches = !filter.traffic || row.traffic;
      const talentMatches = matchesTalent(row);
      if (talentMatches && accountMatches && trafficMatches) {
        sources.all++;
        sources[row.source]++;
      }
      if (sourceMatches && trafficMatches) {
        if (row.talent) increment(talentCounts, row.talent.id);
        else unassigned++;
        if (talentMatches) increment(accountCounts, row.account?.id || '');
      }
      if (sourceMatches && talentMatches && accountMatches) {
        if (row.traffic) traffic++;
        if (trafficMatches) ids.add(row.id);
      }
    }
    const talents = [...index.talents.values()].map(({id, name, avatar, accounts}) => ({
      id, name, avatar, count: talentCounts.get(id) || 0,
      accounts: id === filter.talent ? [...accounts.values()].map(account => ({
        id: account.id, name: account.name, count: accountCounts.get(account.id) || 0,
      })) : [],
    }));
    if ((unassigned > 0 && index.talents.size > 0) || filter.talent === unassignedTalentId) {
      talents.push({id: unassignedTalentId, name: unassignedTalentName, avatar: '', count: unassigned, accounts: []});
    }
    return [tab, {ids, sources, talents, traffic}];
  })) as Record<Tab, {ids: Set<string>; sources: Record<Source, number>; talents: (Option & {accounts: Option[]})[]; traffic: number}>;
  const description = [
    filter.query && '“' + filter.query + '”',
    index.accounts.get(filter.account)?.name
      || (filter.talent === unassignedTalentId ? unassignedTalentName : index.talents.get(filter.talent)?.name),
    filter.product, filter.source !== 'all' && workspaceSources[filter.source], filter.traffic && '流量',
  ].filter(Boolean).join(' · ');
  return {active, tabs, description};
}

function suggest(index: Index, tab: Tab, text: string): WorkspaceSuggestion[] {
  const query = normalize(text);
  const talents = new Map<string, number>(), accounts = new Map<string, number>(), products = new Map<string, number>();
  let titles = 0;
  for (const row of index.byTab[tab]) {
    if (row.titles.some(title => title.includes(query))) titles++;
    if (row.searchTalent.includes(query)) increment(talents, row.talent?.id || '');
    if (row.searchAccount.includes(query)) increment(accounts, row.account?.id || '');
    for (const product of row.products) {
      if (normalize(product).includes(query) || row.product.includes(query)) increment(products, product);
    }
  }
  return [
    {kind: 'title', id: text, name: '片名里有“' + text + '”', count: titles},
    ...[...talents].map(([id, count]) => {
      const {name, avatar} = index.talents.get(id)!;
      return {kind: 'talent' as const, id, name, avatar, count};
    }),
    ...[...accounts].slice(0, 4).map(([id, count]) => {
      const {name, talent} = index.accounts.get(id)!;
      return {kind: 'account' as const, id, name, avatar: talent?.avatar, talent: talent?.id, count};
    }),
    ...[...products].map(([name, count]) => ({kind: 'product' as const, id: name, name, count})),
  ];
}

export class WorkspaceFilterCache {
  private input?: {items: readonly Item[]; labels: Map<string, string>; trafficTitles: Map<string, string>; data?: WorkspaceFilterData; reviewed?: ReadonlySet<string>};
  private index?: Index;
  private derived?: {filter: WorkspaceFilter; value: ReturnType<typeof derive>};
  private suggestions?: {tab: Tab; text: string; value: WorkspaceSuggestion[]};

  read(items: readonly Item[], labels: Map<string, string>, trafficTitles: Map<string, string>, data: WorkspaceFilterData | undefined, filter: WorkspaceFilter, reviewed?: ReadonlySet<string>) {
    const previous = this.input;
    if (!previous || previous.items !== items || previous.labels !== labels ||
      previous.trafficTitles !== trafficTitles || previous.data !== data || previous.reviewed !== reviewed) {
      this.input = {items, labels, trafficTitles, data, reviewed};
      this.index = buildIndex(items, labels, trafficTitles, data, reviewed);
      this.derived = undefined;
      this.suggestions = undefined;
    }
    if (!this.derived || this.derived.filter !== filter) this.derived = {filter, value: derive(this.index!, filter)};
    return this.derived.value;
  }

  suggest(tab: Tab, text: string) {
    if (this.suggestions?.tab !== tab || this.suggestions.text !== text)
      this.suggestions = {tab, text, value: this.index && text ? suggest(this.index, tab, text) : []};
    return this.suggestions.value;
  }
}

export function filteredWorkspaceDates(dates: DraftDate[], ids: ReadonlySet<string>, items: readonly Item[]) {
  const byId = new Map(items.map(item => [item.id, item]));
  return dates.map(date => {
    const matched = date.ids.filter(id => ids.has(id));
    return {
      ...date, ids: matched, pendingIds: date.pendingIds.filter(id => ids.has(id)),
      covers: matched.length ? matched.slice(0, 3).map(id => ({id, img: byId.get(id)?.img})) : date.covers,
      filtered: true,
    };
  });
}
