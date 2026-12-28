import {Fragment, useEffect, useId, useRef, useState, type KeyboardEvent} from 'react';
import {CoverImage} from '../../components/CoverImage';
import {
  emptyWorkspaceFilter, isWorkspaceFilterActive, unassignedTalentId, workspaceSources,
  type WorkspaceFilter, type WorkspaceSuggestion,
} from '../../utils/workspace-filter';
import '../../styles/publish/workspace-filter.css';

type Option = {id: string; name: string; count: number; avatar?: string};
export type WorkspaceFilterModel = {
  filter: WorkspaceFilter;
  sources: Record<keyof typeof workspaceSources, number>;
  talents: (Option & {accounts: Option[]})[];
  traffic: number;
  suggest: (query: string) => WorkspaceSuggestion[];
  change: (filter: WorkspaceFilter) => void;
};

const headings = {title: '', talent: '达人', account: '号', product: '产品'};
function Portrait({name, avatar}: {name: string; avatar?: string}) {
  return avatar ? <CoverImage className="wf-portrait" src={avatar} alt=""/>
    : <span className="wf-portrait wf-initial" aria-hidden="true">{Array.from(name)[0]}</span>;
}

export function WorkspaceFilters({model}: {model: WorkspaceFilterModel}) {
  const {filter, sources, talents, traffic, change} = model;
  const [text, setText] = useState(filter.query);
  const [expanded, open] = useState(false);
  const [composing, setComposing] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const menu = useId();
  const query = text.trim();
  const suggestions = expanded && query && query === filter.query && !composing ? model.suggest(query) : [];

  useEffect(() => { setText(filter.query); }, [filter]);
  useEffect(() => {
    if (composing || query === filter.query) return;
    const timer = setTimeout(() => change({...filter, query}), 220);
    return () => clearTimeout(timer);
  }, [change, composing, filter, query]);

  const apply = (patch: Partial<WorkspaceFilter>) => {
    open(false);
    setCursor(-1);
    if (patch.query !== undefined) setText(patch.query);
    change({...filter, query, ...patch});
  };
  const pick = (option: WorkspaceSuggestion) => {
    switch (option.kind) {
      case 'title': apply({query: option.id}); break;
      case 'talent': apply({query: '', talent: option.id, account: ''}); break;
      case 'account': apply({query: '', account: option.id, talent: option.talent || ''}); break;
      case 'product': apply({query: '', product: option.id}); break;
    }
  };
  function searchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (composing || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      open(false);
      setCursor(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (suggestions[cursor]) pick(suggestions[cursor]);
      else apply({query});
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!query) return;
      event.preventDefault();
      open(true);
      if (suggestions.length) setCursor(index => event.key === 'ArrowDown'
        ? (index + 1) % suggestions.length
        : (index <= 0 ? suggestions.length - 1 : index - 1));
    }
  }
  return <section className="wf" aria-label="工作台筛选">
    <div className="wf-first">
      <div className="wf-search-wrap" onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        if (!composing && query !== filter.query) change({...filter, query});
        open(false);
        setCursor(-1);
      }}>
        <div className="wf-search">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
          {filter.product && <span className="wf-token">产品 {filter.product}
            <button type="button" aria-label={'去掉产品 ' + filter.product} onClick={() => apply({product: ''})}>×</button>
          </span>}
          <input ref={input} type="text" role="combobox" aria-autocomplete="list" aria-expanded={!!suggestions.length}
            aria-controls={suggestions.length ? menu : undefined} aria-activedescendant={suggestions[cursor] ? menu + '-' + cursor : undefined}
            aria-label="搜片名、产品、达人、号" placeholder="搜片名、产品、达人、号" autoComplete="off" value={text}
            onFocus={() => open(true)} onKeyDown={searchKey}
            onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
            onChange={event => {setText(event.target.value); open(true); setCursor(-1);}}/>
          {text && <button className="wf-search-clear" type="button" aria-label="清掉搜索" onClick={() => {
            apply({query: ''});
            input.current?.focus();
          }}>×</button>}
        </div>
        {!!suggestions.length && <div className="wf-suggestions" role="listbox" aria-label="搜索提示" id={menu}>
          {suggestions.map((option, index) => <Fragment key={option.kind + option.id}>
            {headings[option.kind] && suggestions[index - 1]?.kind !== option.kind && <div className="wf-suggestion-heading" aria-hidden="true">{headings[option.kind]}</div>}
            <button type="button" tabIndex={-1} role="option" id={menu + '-' + index} aria-selected={cursor === index}
              onMouseDown={event => event.preventDefault()} onClick={() => pick(option)}>
              {option.kind === 'account' || option.kind === 'talent' ? <Portrait name={option.name} avatar={option.avatar}/> : null}
              {option.name}<em>{option.count}</em>
            </button>
          </Fragment>)}
        </div>}
      </div>
      <div className="wf-sources" role="group" aria-label="来源">
        {Object.entries(workspaceSources).map(([id, label]) => {
          const source = id as WorkspaceFilter['source'], selected = source === filter.source;
          return <button type="button" className="wf-chip" key={source} aria-pressed={selected}
            disabled={!sources[source] && !selected && source !== 'all'} onClick={() => apply({source})}>
            {label}<em>{sources[source]}</em>
          </button>;
        })}
        <i className="wf-divider" aria-hidden="true"/>
        <button type="button" className="wf-chip wf-traffic" role="switch" aria-checked={filter.traffic}
          onClick={() => apply({traffic: !filter.traffic})}><i aria-hidden="true"/>只看流量<em>{traffic}</em></button>
      </div>
      {(query || isWorkspaceFilterActive(filter)) && <button type="button" className="wf-clear" onClick={() => apply(emptyWorkspaceFilter)}>不筛了</button>}
    </div>
    {!!talents.length && <div className="wf-talents" role="group" aria-label="达人和号">
      <span className="wf-label">达人</span>
      {talents.map(talent => {
        const selected = filter.talent === talent.id, unassigned = talent.id === unassignedTalentId;
        return <Fragment key={talent.id}>
          <button type="button" className={unassigned ? 'wf-chip wf-talent-unassigned' : 'wf-chip wf-talent'}
            aria-pressed={selected} aria-expanded={unassigned ? undefined : selected}
            disabled={!talent.count && !selected} onClick={() => apply({talent: selected ? '' : talent.id, account: ''})}>
            {!unassigned && <Portrait name={talent.name} avatar={talent.avatar}/>}{talent.name}<em>{talent.count}</em>
          </button>
          {selected && !!talent.accounts.length && <div className="wf-accounts" role="group" aria-label={talent.name + '的号'}>
            {talent.accounts.map((account, index) => {
              const picked = filter.account === account.id;
              const name = account.name.startsWith(talent.name) ? account.name.slice(talent.name.length) || account.name : account.name;
              return <button type="button" key={account.id} className="wf-chip" aria-pressed={picked} title={account.name}
                disabled={!account.count && !picked} style={{animationDelay: Math.min(index, 8) * 40 + 'ms'}}
                onClick={() => apply({account: picked ? '' : account.id})}>{name}<em>{account.count}</em></button>;
            })}
          </div>}
        </Fragment>;
      })}
    </div>}
  </section>;
}

export function WorkspaceFilterEmpty({date, description, days, tabs, clear}: {
  date: boolean; description: string;
  days: {key: string; count: number; pick: () => void}[];
  tabs: {label: string; count: number; pick: () => void}[];
  clear: () => void;
}) {
  return <div className="wf-empty">
    {!days.length && <b role="status">{date ? '这天' : '这里'}没有{description || ''}的片子</b>}
    {days.length ? <><span role="status">别的日子有：</span><div>{days.map(({key, count, pick}) =>
      <button key={key} type="button" onClick={pick}>{key === 'unknown' ? '日期不详' : key.slice(5).replace('-', '.')} 有 {count} 条</button>)}</div></>
      : tabs.length ? <><span>别的页签有：</span><div>{tabs.map(({label, count, pick}) =>
        <button key={label} type="button" onClick={pick}>{label} {count} 条</button>)}</div></>
      : <span>哪儿都没有，换个字搜搜</span>}
    <button type="button" onClick={clear}>不筛了</button>
  </div>;
}

export function WorkspaceTitleMatch({text, query}: {text: string; query?: string}) {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (!query || index < 0) return text;
  const end = index + query.length;
  return <>{text.slice(0, index)}<mark>{text.slice(index, end)}</mark>{text.slice(end)}</>;
}
