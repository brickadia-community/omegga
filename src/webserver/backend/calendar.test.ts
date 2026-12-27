import { describe, expect, it } from 'vitest';
import Calendar from './calendar';

const at = (iso: string) => new Date(iso).getTime();
/** the days the calendar's times are on somewhere */
const days = (calendar: Calendar, timeZone: string) => [
  ...new Set(
    calendar.times.map(time =>
      new Intl.DateTimeFormat('en-CA', { timeZone }).format(time),
    ),
  ),
];

describe('Calendar', () => {
  it('has every day with a message, wherever it is looked at', () => {
    const calendar = new Calendar();
    // 9:30 PM the day before in New York, with more after midnight there
    calendar.addDate(at('2020-12-24T02:30:00Z'));
    calendar.addDate(at('2020-12-24T09:00:00Z'));
    calendar.addDate(at('2020-12-24T04:00:00Z'));
    expect(days(calendar, 'America/New_York')).toEqual([
      '2020-12-23',
      '2020-12-24',
    ]);
    expect(days(calendar, 'UTC')).toEqual(['2020-12-24']);
    expect(days(calendar, 'Pacific/Kiritimati')).toEqual(['2020-12-24']);
  });

  it('keeps two times a day at most', () => {
    const calendar = new Calendar();
    for (let i = 0; i < 1000; i++)
      calendar.addDate(at('2020-01-01T00:00:00Z') + i * 1000);
    expect(calendar.times).toEqual([
      at('2020-01-01T00:00:00Z'),
      at('2020-01-01T00:16:39Z'),
    ]);
  });
});
