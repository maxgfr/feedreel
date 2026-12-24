/**
 * Orchestration of the feedreel pipeline (one video per day).
 *
 *  - `prepare`: fetch RSS + dedup → cache/items/<date>.json (for the skill to read).
 *  - `render` : read the skill-written script → music + Remotion → output/<date>.mp4,
 *               plus a copy-paste caption at output/<date>.txt.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { PreparedItem, RssItem, VideoScriptInput } from '../types';
import { loadConfig, paths } from '../../config/index';
import { assertDate, exclusively, makeWorkDir, replaceTogether, today, writeFileWhole } from '../util';
import { log } from '../log';
import { fetchFeeds } from './fetchRss';
import { openDb, selectNewItems, markSeen, closeDb, type SeenItem } from './dedup';
import { withoutKeys } from './links';
import { loadScript, buildCaption } from './script';
import { assembleMusicVideo } from './music';
import { renderVideo, closeBrowser } from './render';

/** Result of the `prepare` step. */
export interface PrepareResult {
  date: string;
  itemsFile: string;
  count: number;
}

/** Result of the `render` step. */
export interface RenderResult {
  date: string;
  outputFile: string;
  textFile: string;
  title: string;
  description: string;
  hashtags: string[];
}

/**
 * Prepares the day's items: fetch all feeds, select the new ones (dedup WITHOUT
 * marking — items are only marked after a successful render), write the JSON cache.
 */
export async function prepare(args: { date?: string } = {}): Promise<PrepareResult> {
  const cfg = loadConfig();
  const date = args.date ?? today();
  assertDate(date);
  const { itemsFile, scriptFile } = paths(cfg, date);

  let failures = 0;
  const fetched = await fetchFeeds(cfg.feeds, cfg, () => failures++);
  // Not "nothing new today": the list already prepared, if any, stays as it is.
  if (failures === cfg.feeds.length) {
    throw new Error('No feed could be read. Check the connection and the "feeds" of the configuration.');
  }
  const db = openDb(cfg);
  let items: PreparedItem[];
  try {
    items = selectNewItems(db, fetched, cfg.video.maxItems, { mark: false });
  } finally {
    closeDb(db);
  }

  if (fs.existsSync(scriptFile)) items = markLateItems(items, itemsFile);
  writeFileWhole(itemsFile, JSON.stringify(items, null, 2));
  log.info(`${items.length} item(s) prepared → ${itemsFile}`);
  return { date, itemsFile, count: items.length };
}

/** A list prepared before. Throws if there is none, or if it cannot be read. */
function readItems(itemsFile: string): PreparedItem[] {
  const list: unknown = JSON.parse(fs.readFileSync(itemsFile, 'utf8'));
  if (!Array.isArray(list)) throw new Error('not a list');
  return list as PreparedItem[];
}

/**
 * Marks the items that join the list once the script is written. The dates of the two files
 * do not tell them apart: correcting the script later makes it the newer one.
 */
function markLateItems(items: RssItem[], itemsFile: string): PreparedItem[] {
  let known = new Set<string>();
  try {
    known = new Set(readItems(itemsFile).flatMap((item) => (item.afterScript ? [] : [item.id])));
  } catch {
    /* no list for this script: its writer is not known to have seen any of them. */
  }
  return items.map((item): PreparedItem => (known.has(item.id) ? item : { ...item, afterScript: true }));
}

/**
 * Renders the day's video from the skill-written script, writes the copy-paste
 * caption, and marks the day's items as seen (so they don't repeat next time).
 */
export async function render(args: { date?: string } = {}): Promise<RenderResult> {
  const cfg = loadConfig();
  const date = args.date ?? today();
  assertDate(date);
  const p = paths(cfg, date);

  const script = loadScript(p.scriptFile);
  if (script.date !== date) {
    throw new Error(
      `The script in ${p.scriptFile} is dated "${script.date}", which the video would show. Write "${date}" in it, or use --date.`,
    );
  }
  // Read now: the list can change during the render.
  const used = usedItems(p, script);
  const { outputFile, textFile } = p;
  // In the output folder, so that the finished files only have to be renamed.
  const workDir = makeWorkDir(cfg.outputDir);
  try {
    let finishedVideo: string;
    try {
      const video = await assembleMusicVideo({ script, cfg, date, workDir });
      finishedVideo = await renderVideo({ script: video, cfg, workDir });
    } finally {
      await closeBrowser();
    }

    // Copy-paste caption (title + description + hashtags + sources).
    const finishedCaption = path.join(workDir, 'caption.txt');
    const caption = withoutKeys(buildCaption(script, cfg.language.sourcesLabel));
    fs.writeFileSync(finishedCaption, caption.text, 'utf8');
    for (const { site, name } of caption.removed) {
      log.warn(
        `A link to ${site} held what looks like a private key ("${name}"): it is left out of the caption. ` +
          'Check that the link still opens, or give a public one.',
      );
    }

    // Together: a caption never stands next to the video of another script.
    exclusively(path.join(cfg.outputDir, `.${date}.lock`), () =>
      replaceTogether(
        [
          { finished: finishedVideo, file: outputFile },
          { finished: finishedCaption, file: textFile },
        ],
        workDir,
      ),
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  log.info(`Video and caption ready → ${outputFile}`);

  // Mark the day's items as seen now that the video succeeded (idempotent).
  try {
    const db = openDb(cfg);
    try {
      markSeen(db, used);
    } finally {
      closeDb(db);
    }
  } catch (e) {
    log.warn(`The video is ready, but its items could not be marked as seen and may come back: ${String(e)}`);
  }

  return {
    date,
    outputFile,
    textFile,
    // The terminal shows them to copy and paste too.
    title: withoutKeys(script.title).text,
    description: withoutKeys(script.description).text,
    hashtags: script.hashtags,
  };
}

/**
 * The items a video uses up: those of the list its script was written from, chosen or
 * not. An item that joined the list after the script was written is used up only if the
 * script shows it. When the list was prepared again since, only the items the script shows
 * are used up, by address if they left the list.
 */
function usedItems(
  p: { itemsFile: string; scriptFile: string },
  script: VideoScriptInput,
): SeenItem[] {
  const shown = script.segments.flatMap((seg) => (seg.url ? [seg.url] : []));
  let items: PreparedItem[] = [];
  let preparedAgain = true;
  try {
    items = readItems(p.itemsFile);
    preparedAgain = fs.statSync(p.itemsFile).mtimeMs > fs.statSync(p.scriptFile).mtimeMs;
  } catch {
    log.warn(`Items cache unreadable (${p.itemsFile}): only the items shown are marked as seen.`);
  }
  const listed = new Set(items.map((item) => item.url));
  // The script gives addresses: on a page that several items share, it shows those it was written from.
  const known = new Set(items.flatMap((item) => (item.afterScript ? [] : [item.url])));
  const isShown = (item: PreparedItem) => shown.includes(item.url) && !(item.afterScript && known.has(item.url));
  if (!preparedAgain && shown.every((url) => listed.has(url))) {
    return items.filter((item) => !item.afterScript || isShown(item));
  }
  return [
    ...items.filter(isShown),
    ...shown.filter((url) => !listed.has(url)).map((id) => ({ id })),
  ];
}
