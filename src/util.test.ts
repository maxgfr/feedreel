import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertDate, exclusively, makeWorkDir, previousOf, replaceTogether, stripHtml, today } from './util';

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

describe('finished files', () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const content = () =>
    Object.fromEntries(
      fs
        .readdirSync(dir)
        .filter((name) => name !== 'work')
        .map((name) => [name, fs.readFileSync(file(name), 'utf8')]),
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedreel-util-'));
    fs.mkdirSync(file('work'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pair = () => [
    { finished: file('work/video'), file: file('day.mp4') },
    { finished: file('work/caption'), file: file('day.txt') },
  ];

  it('leaves both files and their previous versions alone when one cannot be moved', () => {
    const before = { 'day.mp4': 'A', 'day.txt': 'a', 'day.previous.mp4': '0', 'day.previous.txt': 'o' };
    for (const [name, text] of Object.entries(before)) fs.writeFileSync(file(name), text);
    // The caption is missing.
    fs.writeFileSync(file('work/video'), 'B');
    expect(() => replaceTogether(pair(), file('work'))).toThrow();
    expect(content()).toEqual(before);
    fs.writeFileSync(file('work/caption'), 'b');
    replaceTogether(pair(), file('work'));
    expect(content()).toEqual({ 'day.mp4': 'B', 'day.txt': 'b', 'day.previous.mp4': 'A', 'day.previous.txt': 'a' });
  });

  it('does not keep the caption of an older video next to the previous one', () => {
    fs.writeFileSync(file('day.mp4'), 'A');
    fs.writeFileSync(file('day.previous.txt'), 'o');
    fs.writeFileSync(file('work/video'), 'B');
    fs.writeFileSync(file('work/caption'), 'b');
    replaceTogether(pair(), file('work'));
    expect(content()).toEqual({ 'day.mp4': 'B', 'day.txt': 'b', 'day.previous.mp4': 'A' });
  });

  it('takes over the lock of a process that was killed', () => {
    const lock = file('work/lock');
    fs.mkdirSync(lock);
    const longAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, longAgo, longAgo);
    let ran = false;
    exclusively(lock, () => (ran = true));
    expect(ran).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('removes the unfinished files of a dead render only', () => {
    const running = makeWorkDir(file('work'));
    // No process has this number: it is above the highest one of Linux and macOS.
    fs.mkdirSync(file('work/.render-99999999-dead'));
    const own = makeWorkDir(file('work'));
    expect(own).not.toBe(running);
    expect(fs.readdirSync(file('work')).sort()).toEqual([running, own].map((d) => path.basename(d)).sort());
  });
});
