import type {MakeVersion} from '../../../shared/editing/make';
import {dateLabel, groupByDraftDate, type DraftDate} from '../publish/draft-dates';

export function groupDedupDates(rows: MakeVersion[], today: string) {
  return groupByDraftDate(rows, row => row.status === 'done' ? row.completedAt ?? row.createdAt : row.createdAt)
    .map(([key, versions]) => {
      const done = versions.filter(row => row.status === 'done');
      const failed = versions.filter(row => row.status === 'failed').length;
      const working = versions.length - done.length - failed;
      const pills = [
        {tone: 'days', text: done.length ? done.length + ' 份好了' : ''},
        {tone: 'sending', text: working ? '正在做 ' + working : ''},
        {tone: 'failed', text: failed ? '没做成 ' + failed : ''},
      ].filter(pill => pill.text);
      const date: DraftDate = {
        key, ...dateLabel(key, '做好的'), today: key === today,
        ids: versions.map(row => row.id), pendingIds: done.map(row => row.id),
        covers: [...done, ...versions.filter(row => row.status !== 'done')]
          .slice(0, 3).map(row => ({id: row.id, img: row.cover || row.sources[0]?.img})),
        urgent: false, pills, status: {tone:'', text:pills.map(pill => pill.text).join('，')},
        summary: working ? working + ' 份还在做' : '',
      };
      return {date, versions, done};
    });
}
