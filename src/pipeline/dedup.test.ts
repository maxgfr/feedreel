import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { GlobalConfig, RssItem } from '../types';
import { closeDb, markSeen, openDb, selectNewItems } from './dedup';

/** Creates a test config pointing `dbPath` at a unique temporary file. */
function makeTestConfig(): GlobalConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedreel-dedup-'));
  return {
    projectRoot: dir,
    outputDir: path.join(dir, 'output'),
    cacheDir: path.join(dir, 'cache'),
    dbPath: path.join(dir, 'feedreel-test.db'),
    fps: 30,
    width: 1080,
    height: 1920,
    feedTimeoutMs: 12000,
    language: {
      name: 'English',
      uiLabel: 'NEWS',
      dateLocale: 'en-US',
      topLabel: 'Top',
      subscribeLabel: 'Subscribe',
      joinLabel: 'Join the debate',
      sourcesLabel: 'Sources',
    },
    video: { label: 'Daily News', emoji: '📰', accentColor: '#4ea8ff', maxItems: 2, subscribeText: 'Subscribe' },
    feeds: ['https://example.com/feed.xml'],
    music: { dir: 'assets/music', fadeSec: 1.5, volume: 1 },
    scene: { introSec: 3, itemSec: 4, outroSec: 3 },
  };
}

/** Max items kept by selectNewItems in these tests. */
const MAX_ITEMS = 2;

/** Builds a test item; `publishedAt` drives the freshness. */
function item(id: string, publishedAt: string): RssItem {
  return {
    id,
    title: `Title ${id}`,
    url: `https://example.com/${id}`,
    summary: `Summary ${id}`,
    source: 'example.com',
    publishedAt,
  };
}

describe('dedup', () => {
  let cfg: GlobalConfig;
  let db: Database.Database;

  beforeEach(() => {
    cfg = makeTestConfig();
    db = openDb(cfg);
  });

  afterEach(() => {
    closeDb(db);
    // Remove the temporary directory (database + WAL/SHM files).
    fs.rmSync(cfg.projectRoot, { recursive: true, force: true });
  });

  it('creates the database file on open', () => {
    expect(fs.existsSync(cfg.dbPath)).toBe(true);
  });

  it('returns the new items sorted by freshness and truncated to maxItems', () => {
    const items: RssItem[] = [
      item('a', '2026-06-01T08:00:00.000Z'),
      item('b', '2026-06-03T08:00:00.000Z'), // the freshest
      item('c', '2026-06-02T08:00:00.000Z'),
    ];

    const kept = selectNewItems(db, items, MAX_ITEMS);

    // maxItems = 2: we keep the two freshest, in descending order.
    expect(kept.map((i) => i.id)).toEqual(['b', 'c']);
  });

  it('returns [] on the 2nd call (items already marked)', () => {
    const items: RssItem[] = [
      item('a', '2026-06-01T08:00:00.000Z'),
      item('b', '2026-06-03T08:00:00.000Z'),
    ];

    const first = selectNewItems(db, items, MAX_ITEMS);
    expect(first.map((i) => i.id)).toEqual(['b', 'a']);

    // 2nd pass with the same items: everything has already been seen.
    const second = selectNewItems(db, items, MAX_ITEMS);
    expect(second).toEqual([]);
  });

  it('discards an item marked by its address', () => {
    const [a, b] = [item('a', '2026-06-01T08:00:00.000Z'), item('b', '2026-06-03T08:00:00.000Z')];
    markSeen(db, [{ id: a.url }]);
    expect(selectNewItems(db, [a, b], MAX_ITEMS).map((i) => i.id)).toEqual(['b']);
  });

  it('discards an article seen before that comes back with another id', () => {
    const a = item('a', '2026-06-01T08:00:00.000Z');
    expect(selectNewItems(db, [a], MAX_ITEMS).map((i) => i.id)).toEqual(['a']);
    const again = { ...a, id: 'a-again', publishedAt: '2026-06-04T08:00:00.000Z' };
    expect(selectNewItems(db, [again, item('b', '2026-06-03T08:00:00.000Z')], MAX_ITEMS).map((i) => i.id)).toEqual([
      'b',
    ]);
  });

  it('offers once, as its freshest version, an article that two feeds give with two ids', () => {
    const a = item('a', '2026-06-02T08:00:00.000Z');
    const copy = { ...a, id: 'a-copy', publishedAt: '2026-06-03T08:00:00.000Z' };
    const b = item('b', '2026-06-01T08:00:00.000Z');
    expect(selectNewItems(db, [a, copy, b], MAX_ITEMS).map((i) => i.id)).toEqual(['a-copy', 'b']);
  });

  it('still offers the news of a feed whose items all link to the same page', () => {
    const entry = (id: string, day: number) => ({ ...item(id, `2026-06-0${day}T08:00:00.000Z`), url: 'https://example.com/' });
    const old = [entry('a', 1), entry('b', 2), entry('c', 3)];
    expect(selectNewItems(db, old, 10).map((i) => i.id)).toEqual(['c', 'b', 'a']);
    expect(selectNewItems(db, [entry('d', 4), ...old], 10).map((i) => i.id)).toEqual(['d']);
  });

  it('offers two news items that link to the same page but do not have the same title', () => {
    const entry = (id: string, title: string, day: number) => ({
      ...item(id, `2026-06-0${day}T08:00:00.000Z`),
      title,
      url: 'https://example.com/changelog',
    });
    const [one, two] = [entry('1', 'Version 1.0', 1), entry('2', 'Version 1.1', 2)];
    expect(selectNewItems(db, [one, two], 10).map((i) => i.id)).toEqual(['2', '1']);
    expect(selectNewItems(db, [two, entry('3', 'Version 1.2', 3)], 10).map((i) => i.id)).toEqual(['3']);
  });

  it('takes a title that only adds the name of the site for the same article', () => {
    const a = item('a', '2026-06-02T08:00:00.000Z');
    const copy = { ...a, id: 'a-copy', title: 'title  a | Example', publishedAt: '2026-06-03T08:00:00.000Z' };
    expect(selectNewItems(db, [a, copy], MAX_ITEMS).map((i) => i.id)).toEqual(['a-copy']);
  });

  it('still knows the items of a database that only holds ids', () => {
    const [a, b] = [item('a', '2026-06-01T08:00:00.000Z'), item('b', '2026-06-03T08:00:00.000Z')];
    markSeen(db, [{ id: a.id }]);
    expect(selectNewItems(db, [a, b], MAX_ITEMS).map((i) => i.id)).toEqual(['b']);
  });

  it('marks nothing when opts.mark = false', () => {
    const items: RssItem[] = [
      item('a', '2026-06-01T08:00:00.000Z'),
      item('b', '2026-06-03T08:00:00.000Z'),
    ];

    const first = selectNewItems(db, items, MAX_ITEMS, { mark: false });
    expect(first.map((i) => i.id)).toEqual(['b', 'a']);

    // Since nothing was marked, a second call returns the items again.
    const second = selectNewItems(db, items, MAX_ITEMS, { mark: false });
    expect(second.map((i) => i.id)).toEqual(['b', 'a']);

    // And a marking call afterwards still works normally.
    const third = selectNewItems(db, items, MAX_ITEMS);
    expect(third.map((i) => i.id)).toEqual(['b', 'a']);
    const fourth = selectNewItems(db, items, MAX_ITEMS);
    expect(fourth).toEqual([]);
  });
});
