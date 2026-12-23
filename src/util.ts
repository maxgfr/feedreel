import fs from 'node:fs';
import path from 'node:path';

/** Today's date in YYYY-MM-DD format (local time). */
export function today(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Checks a date given by the user: YYYY-MM-DD and on the calendar (it also names files). */
export function assertDate(date: string): void {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : undefined;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`"${date}" is not a date of the calendar written YYYY-MM-DD.`);
  }
}

/** Writes a text file whole or not at all: an interrupted write leaves the old one. */
export function writeFileWhole(file: string, text: string): void {
  ensureDir(path.dirname(file));
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, text, 'utf8');
  fs.renameSync(partial, file);
}

/** Path of the version a file replaced (e.g. "2026-06-06.previous.mp4"). */
export function previousOf(file: string): string {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}.previous${ext}`);
}

/** Puts a finished file in place, and keeps the one it replaces next to it. */
export function putInPlace(finished: string, file: string): void {
  if (fs.existsSync(file)) fs.renameSync(file, previousOf(file));
  fs.renameSync(finished, file);
}

/** Creates a directory (recursive, idempotent). */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** Extracts the domain from a URL (e.g. "https://krebsonsecurity.com/x" -> "krebsonsecurity.com"). */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Removes HTML tags and normalizes whitespace. */
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    // Last: "&amp;lt;" is the text "&lt;", not a tag.
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cleanly truncates to `max` characters (on a word boundary if possible). */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice).trimEnd() + '…';
}

/**
 * Number of frames covering a given duration (PURE).
 * Always ≥ 1 frame, even for a tiny duration.
 */
export function framesForDuration(durationSec: number, fps: number): number {
  return Math.max(1, Math.ceil(durationSec * fps));
}
