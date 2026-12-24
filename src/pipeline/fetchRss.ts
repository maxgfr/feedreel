/**
 * Fetching and normalization of the RSS/Atom feeds.
 *
 * Two responsibilities:
 *  - `normalizeRssItems`: a PURE function that turns a parsed feed object
 *    (output of rss-parser) into an array of normalized, de-duplicated `RssItem`.
 *  - `fetchFeeds`: a network side effect that downloads all feeds in parallel,
 *    parses each one, then aggregates the normalized items.
 *    A failing feed is silently ignored (warn log, we keep going).
 */

import { isUtf8 } from 'node:buffer';
import Parser from 'rss-parser';
import type { GlobalConfig, RssItem } from '../types';
import { domainOf, stripHtml, truncate } from '../util';
import { createLogger } from '../log';

const logger = createLogger('fetchRss');

/** Maximum length of the normalized summary. */
const SUMMARY_MAX = 280;

/** Minimal (and lenient) shape of a feed entry as produced by rss-parser. */
interface RawFeedItem {
  guid?: unknown;
  link?: unknown;
  title?: unknown;
  contentSnippet?: unknown;
  content?: unknown;
  summary?: unknown;
  isoDate?: unknown;
  pubDate?: unknown;
}

/** Returns the value if it is a non-empty string, otherwise `undefined`. */
function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Date floor for items without a usable date (ranks them LAST). */
const DATE_FLOOR = new Date(0).toISOString();

/**
 * Converts a date (isoDate then pubDate) into an ISO 8601 string.
 * Falls back to a FLOOR (epoch) if nothing usable: an item without a date must
 * not be wrongly treated as "the freshest" (which would disrupt the freshness
 * sort). It is therefore ranked last.
 */
function toIsoDate(isoDate?: string, pubDate?: string): string {
  const candidate = isoDate ?? pubDate;
  if (candidate) {
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return DATE_FLOOR;
}

/**
 * Normalizes the entries of ONE already-parsed feed into `RssItem` (PURE, no network).
 *
 * Rules:
 *  - `id` = guid otherwise link; an entry without guid or link is discarded.
 *  - `url` = link (otherwise, failing that, the guid); `source` = domain of the url.
 *  - `summary` = `truncate(stripHtml(contentSnippet|content|summary), 280)`.
 *  - `publishedAt` = ISO 8601 from isoDate|pubDate (fallback: epoch floor).
 *  - de-duplication by `id` (first occurrence kept).
 */
export function normalizeRssItems(parsed: unknown): RssItem[] {
  const rawItems = extractItems(parsed);
  const result: RssItem[] = [];
  const seen = new Set<string>();

  for (const raw of rawItems) {
    const guid = asString(raw.guid);
    const link = asString(raw.link);
    const id = guid ?? link;
    // Without a stable identifier we can neither de-duplicate nor track the item.
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const url = link ?? guid ?? '';
    const rawSummary =
      asString(raw.contentSnippet) ?? asString(raw.content) ?? asString(raw.summary) ?? '';

    result.push({
      id,
      title: asString(raw.title) ?? '',
      url,
      summary: truncate(stripHtml(rawSummary), SUMMARY_MAX),
      source: domainOf(url),
      publishedAt: toIsoDate(asString(raw.isoDate), asString(raw.pubDate)),
    });
  }

  return result;
}

/** Extracts the `items` array from a parsed feed object, defensively. */
function extractItems(parsed: unknown): RawFeedItem[] {
  if (parsed && typeof parsed === 'object' && 'items' in parsed) {
    const items = (parsed as { items?: unknown }).items;
    if (Array.isArray(items)) return items as RawFeedItem[];
  }
  return [];
}

/** Decoder for an encoding by its label, or `undefined` if the label is unknown. */
function decoderOf(label: string | undefined): TextDecoder | undefined {
  try {
    return label ? new TextDecoder(label) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Text of an XML document, in the encoding it says: byte order mark, then HTTP charset, then
 * XML declaration. UTF-8 when nothing says it, or with a label that is not known. A text that is
 * UTF-8 and declares it is read so even if HTTP says otherwise: many servers send one charset
 * for all their files.
 */
function decodeXml(bytes: Uint8Array, contentType: string): string {
  const [first, second, third] = bytes;
  let mark: string | undefined;
  if (first === 0xef && second === 0xbb && third === 0xbf) mark = 'utf-8';
  if (first === 0xfe && second === 0xff) mark = 'utf-16be';
  if (first === 0xff && second === 0xfe) mark = 'utf-16le';

  const charset = /;\s*charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1];

  // The declaration only holds ASCII characters: any encoding that extends ASCII reads it.
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 256));
  const declared = /^\s*<\?xml\s[^>]*?\sencoding\s*=\s*["']([^"']+)["']/i.exec(start)?.[1];
  // Read as ASCII, so not UTF-16, whatever it says.
  const fromDeclaration = decoderOf(declared?.replace(/^(?:utf-?16|ucs-?2|unicode).*$/i, 'utf-8'));

  const provenUtf8 = fromDeclaration?.encoding === 'utf-8' && isUtf8(bytes) ? fromDeclaration : undefined;

  const decoder = decoderOf(mark) ?? provenUtf8 ?? decoderOf(charset) ?? fromDeclaration ?? new TextDecoder();
  return decoder.decode(bytes);
}

/**
 * Downloads a feed (fetch bounded by AbortController + `cfg.feedTimeoutMs`),
 * parses it via rss-parser, and returns its normalized items.
 * Any error (timeout, non-OK HTTP, parse) is propagated to the caller
 * (caught higher up by `Promise.allSettled`).
 */
async function fetchFeed(feedUrl: string, cfg: GlobalConfig): Promise<RssItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.feedTimeoutMs);
  try {
    const response = await fetch(feedUrl, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const xml = decodeXml(bytes, response.headers.get('content-type') ?? '');
    const parsed = await new Parser().parseString(xml);
    return normalizeRssItems(parsed);
  } finally {
    clearTimeout(timer);
  }
}

/** Site of a feed: the rest of a private address (user, path, query) can hold its key. */
function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return 'unreadable address';
  }
}

/** Why a feed failed, without its address or any other: only the sites are named. */
function publicReason(reason: unknown, feedUrl: string): string {
  let text = String(reason).replaceAll(feedUrl, hostOf(feedUrl));
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, hostOf);
  try {
    // The server can quote what it was asked for, without the site.
    const { pathname, search } = new URL(feedUrl);
    for (const part of [pathname, search]) {
      if (part.length > 1) text = text.replaceAll(part, '…');
    }
  } catch {
    /* no parts to remove. */
  }
  return text;
}

/**
 * Fetches ALL feeds in parallel (`Promise.allSettled`).
 * A failing feed is silently ignored (warn log, we keep going).
 * The items from successful feeds are aggregated then de-duplicated by `id`
 * (the same article may appear in two feeds).
 * `onFailure` is called once per feed that could not be read.
 */
export async function fetchFeeds(
  feeds: string[],
  cfg: GlobalConfig,
  onFailure: () => void = () => {},
): Promise<RssItem[]> {
  const settled = await Promise.allSettled(feeds.map((feedUrl) => fetchFeed(feedUrl, cfg)));

  const merged: RssItem[] = [];
  const seen = new Set<string>();

  settled.forEach((outcome, index) => {
    const feedUrl = feeds[index] ?? '<unknown>';
    if (outcome.status === 'rejected') {
      // A private feed often holds its key in its address: its place in the configuration names it.
      logger.warn(
        `Feed ${index + 1} of the configuration ignored (${hostOf(feedUrl)}): ${publicReason(outcome.reason, feedUrl)}`,
      );
      onFailure();
      return;
    }
    for (const item of outcome.value) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  });

  return merged;
}
