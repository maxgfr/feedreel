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

/**
 * Puts finished files in place together, and keeps the ones they replace next to them.
 * If one of them cannot be moved, all of them stay as they were.
 * `aside` is a folder of the caller, on the same disk, for what is no longer needed.
 */
export function replaceTogether(files: { finished: string; file: string }[], aside: string): void {
  const undo: (() => void)[] = [];
  const move = (from: string, to: string): void => {
    fs.renameSync(from, to);
    undo.unshift(() => fs.renameSync(to, from));
  };
  try {
    const current = files.map(({ file }) => file).filter((file) => fs.existsSync(file));
    if (current.length > 0) {
      // Every older version goes, so that the ones kept belong together.
      files.forEach(({ file }, i) => {
        const previous = previousOf(file);
        if (fs.existsSync(previous)) move(previous, path.join(aside, `older-${i}`));
      });
      for (const file of current) move(file, previousOf(file));
    }
    for (const { finished, file } of files) move(finished, file);
  } catch (e) {
    for (const step of undo) {
      try {
        step();
      } catch {
        /* the others can still go back, and the first failure is the one to report. */
      }
    }
    throw e;
  }
}

/** Age (ms) of a lock left by a process that was killed: holding one takes an instant. */
const STALE_LOCK_MS = 10_000;

/** Runs `work` while no other process does so with the same `lock` (a folder that must not exist). */
export function exclusively(lock: string, work: () => void): void {
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const since = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
    if (since !== undefined && Date.now() - since > STALE_LOCK_MS) {
      fs.rmSync(lock, { recursive: true, force: true });
    } else {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    work();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

const WORK_DIR = /^\.render-(\d+)-/;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Creates a folder in `parent` for the unfinished files of one render, never shared with
 * another. Removes those of renders that were stopped before they could clean up.
 */
export function makeWorkDir(parent: string): string {
  ensureDir(parent);
  for (const name of fs.readdirSync(parent)) {
    const pid = WORK_DIR.exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) {
      fs.rmSync(path.join(parent, name), { recursive: true, force: true });
    }
  }
  return fs.mkdtempSync(path.join(parent, `.render-${process.pid}-`));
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
