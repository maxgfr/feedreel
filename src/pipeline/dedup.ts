import Database from 'better-sqlite3';
import path from 'node:path';
import type { GlobalConfig, RssItem } from '../types';
import { ensureDir } from '../util';
import { createLogger } from '../log';

const log = createLogger('dedup');

/**
 * Opens (and initializes) the SQLite deduplication database.
 * Creates the parent directory and the `seen_items` table if needed.
 */
export function openDb(cfg: GlobalConfig): Database.Database {
  // Make sure the database folder exists (the database itself may not exist yet).
  ensureDir(path.dirname(cfg.dbPath));
  const db = new Database(cfg.dbPath);
  // WAL: better performance for the pipeline's sequential read/write workload.
  db.pragma('journal_mode = WAL');
  db.exec(
    `CREATE TABLE IF NOT EXISTS seen_items (
      id TEXT PRIMARY KEY,
      first_seen_at TEXT NOT NULL
    )`,
  );
  return db;
}

/** From this number of items on, an address is a page they share (a home page, a changelog). */
const SHARED_BY = 3;

/** Addresses that say nothing about which story an item is. */
function sharedAddresses(items: RssItem[]): Set<string> {
  const uses = new Map<string, number>();
  for (const { url } of items) uses.set(url, (uses.get(url) ?? 0) + 1);
  return new Set([...uses].flatMap(([url, count]) => (count >= SHARED_BY ? [url] : [])));
}

/**
 * Selects the items never seen before.
 *
 * - Discards the items whose id, or address, is already present in the database: the same
 *   article can come back with another id. An address that several items share does not count.
 * - Sorts by `publishedAt` DESCENDING (freshest first), and keeps one item per address.
 * - Truncates to `maxItems`.
 * - If `opts.mark !== false`, marks the kept ids (`INSERT OR IGNORE`).
 *
 * Returns the kept items.
 */
export function selectNewItems(
  db: Database.Database,
  items: RssItem[],
  maxItems: number,
  opts: { mark?: boolean } = {},
): RssItem[] {
  const seenStmt = db.prepare<[string], { id: string }>('SELECT id FROM seen_items WHERE id = ?');

  const shared = sharedAddresses(items);

  // Keep only the items missing from the database.
  const fresh = items.filter(
    (item) =>
      seenStmt.get(item.id) === undefined && (shared.has(item.url) || seenStmt.get(item.url) === undefined),
  );

  // Sort by descending freshness (ISO 8601 date -> safe lexicographic comparison).
  fresh.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0));

  // One item per address, then truncate to the maximum number of items.
  const offered = new Set<string>();
  const kept = fresh
    .filter((item) => {
      if (shared.has(item.url)) return true;
      if (offered.has(item.url)) return false;
      offered.add(item.url);
      return true;
    })
    .slice(0, maxItems);

  // Marking (enabled by default): we only record the items actually kept.
  // NB: the orchestrator instead calls with { mark: false } then markSeen() AFTER
  // the video fully succeeds, so a downstream failure does not "consume" the items.
  if (opts.mark !== false) {
    markSeen(db, kept);
  }

  log.info(`${kept.length}/${items.length} item(s) kept`);
  return kept;
}

/** What identifies an item once its video exists. */
export type SeenItem = Pick<RssItem, 'id'> & Partial<Pick<RssItem, 'url'>>;

/**
 * Permanently marks items as seen (`INSERT OR IGNORE`), by id and by address. Both go in the
 * same column: a database that only holds ids stays valid.
 * Call once the video has been produced successfully (idempotent).
 */
export function markSeen(db: Database.Database, items: SeenItem[]): void {
  if (items.length === 0) return;
  const insertStmt = db.prepare<[string, string]>(
    'INSERT OR IGNORE INTO seen_items (id, first_seen_at) VALUES (?, ?)',
  );
  const now = new Date().toISOString();
  const insertMany = db.transaction((rows: SeenItem[]) => {
    for (const row of rows) {
      insertStmt.run(row.id, now);
      if (row.url) insertStmt.run(row.url, now);
    }
  });
  insertMany(items);
}

/** Closes the database cleanly. */
export function closeDb(db: Database.Database): void {
  db.close();
}
