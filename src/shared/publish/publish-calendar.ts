
export interface CalendarCounts {
  planned: number;
  published: number;
  failed: number;
}

export interface PublishCalendarMonth {
  month: string;
  days: (CalendarCounts & {day: string; groups: (CalendarCounts & {groupId: string})[]})[];
  festivals: {day: string; name: string; kind: string}[];
}

export interface PublishCalendarDay {
  day: string;
  groups: (CalendarCounts & {
    groupId: string;
    name: string;
    talents: (CalendarCounts & {
      talentId: string | null;
      name: string;
      accounts: (CalendarCounts & {accountId: string; name: string})[];
    })[];
  })[];
}
