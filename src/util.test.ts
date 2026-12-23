import { describe, expect, it } from 'vitest';
import { assertDate, previousOf, stripHtml, today } from './util';

describe('dates', () => {
  it('names the day of the local calendar, just before and after midnight', () => {
    expect(today(new Date(2026, 2, 28, 23, 59, 59))).toBe('2026-03-28');
    expect(today(new Date(2026, 2, 29, 0, 0, 0))).toBe('2026-03-29');
  });

  it('accepts only real dates', () => {
    expect(() => assertDate('2028-02-29')).not.toThrow();
    for (const date of ['2026-02-29', '2026-13-01', '2026-1-1', '', '2026-06-06T10:00']) {
      expect(() => assertDate(date)).toThrow(/not a date/);
    }
  });
});

describe('stripHtml', () => {
  it('decodes each entity once', () => {
    expect(stripHtml('<p>Tom &amp; Jerry write &amp;lt;b&amp;gt;</p>')).toBe('Tom & Jerry write &lt;b&gt;');
  });
});

describe('previousOf', () => {
  it('keeps the extension', () => {
    expect(previousOf('/out/2026-06-06.mp4')).toBe('/out/2026-06-06.previous.mp4');
  });
});
