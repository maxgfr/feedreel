/**
 * The two commands from end to end, in a temporary folder: no network (`fetch` is
 * stubbed), no browser (Remotion is stubbed) and no ffmpeg (a small script stands for it).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resetAppConfigCache } from '../../config/load';
import { prepare, render } from './orchestrate';

vi.mock('@remotion/bundler', () => ({ bundle: async () => 'http://bundle.test' }));
vi.mock('@remotion/renderer', () => ({
  openBrowser: async () => ({ close: async () => {} }),
  selectComposition: async () => ({}),
  renderMedia: async ({ outputLocation }: { outputLocation: string }) => {
    fs.writeFileSync(outputLocation, 'silent');
  },
}));

const DATE = '2026-06-06';

/**
 * Writes its output file, then fails when FAKE_FFMPEG_EXIT says so. When FAKE_FFMPEG_PAIR is a
 * folder, it first waits there for a second ffmpeg (5 s at most).
 */
const FAKE_FFMPEG = `#!/bin/sh
for out; do :; done
printf "$FAKE_FFMPEG_TEXT" > "$out"
if [ -n "$FAKE_FFMPEG_PAIR" ]; then
  : > "$FAKE_FFMPEG_PAIR/$$"
  tries=0
  while [ "$(ls "$FAKE_FFMPEG_PAIR" | wc -l)" -lt 2 ] && [ "$tries" -lt 50 ]; do
    sleep 0.1
    tries=$((tries + 1))
  done
fi
exit "$FAKE_FFMPEG_EXIT"
`;

const CONFIG = `
format: { width: 1080, height: 1920, fps: 30 }
language: { name: English, uiLabel: NEWS, dateLocale: en-US }
video: { label: Daily, emoji: N, accentColor: '#4ea8ff', maxItems: 10, subscribeText: Follow }
feeds: ['https://feed.test/rss']
music: { dir: no-music }
`;

let dir: string;
const file = (...parts: string[]) => path.join(dir, ...parts);
const read = (...parts: string[]) => fs.readFileSync(file(...parts), 'utf8');

/** `page:title` for an item that links to a page it shares with others. */
function publish(...names: string[]) {
  const items = names
    .map((n) => `<item><guid>id-${n}</guid><link>https://site.test/${n.replace(/:.*/, '')}</link><title>${n}</title></item>`)
    .join('');
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(xml)));
}

function writeScript(names: string[], date = DATE) {
  fs.mkdirSync(file('cache', 'scripts'), { recursive: true });
  const segments = names.map((n) => ({ type: 'item', headline: n, url: `https://site.test/${n}` }));
  fs.writeFileSync(
    file('cache', 'scripts', `${DATE}.json`),
    JSON.stringify({ date, title: names.join(), description: '', hashtags: [], segments }),
  );
}

/** Says when a file was written: two writes of a test can share the same millisecond. */
function writtenAt(hour: number, ...parts: string[]) {
  const time = new Date(2026, 5, 6, hour);
  fs.utimesSync(file(...parts), time, time);
}

const prepared = () =>
  (JSON.parse(read('cache', 'items', `${DATE}.json`)) as { title: string }[]).map((i) => i.title).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedreel-run-'));
  fs.writeFileSync(file('config.yaml'), CONFIG);
  fs.mkdirSync(file('bin'));
  fs.writeFileSync(file('bin', 'ffmpeg'), FAKE_FFMPEG, { mode: 0o755 });
  vi.stubEnv('PATH', `${file('bin')}${path.delimiter}${process.env.PATH ?? ''}`);
  vi.stubEnv('FAKE_FFMPEG_TEXT', 'video');
  vi.stubEnv('FAKE_FFMPEG_EXIT', '0');
  vi.stubEnv('FEEDREEL_CONFIG', file('config.yaml'));
  vi.stubEnv('FEEDREEL_OUTPUT_DIR', file('output'));
  vi.stubEnv('FEEDREEL_CACHE_DIR', file('cache'));
  vi.stubEnv('FEEDREEL_DB_PATH', file('seen.db'));
  resetAppConfigCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('render', () => {
  it('leaves no video behind when ffmpeg fails', async () => {
    writeScript(['a']);
    vi.stubEnv('FAKE_FFMPEG_TEXT', 'half');
    vi.stubEnv('FAKE_FFMPEG_EXIT', '1');
    await expect(render({ date: DATE })).rejects.toThrow(/ffmpeg/);
    expect(fs.readdirSync(file('output'))).toEqual([]);
  });

  it('leaves the finished video alone when rendering again fails', async () => {
    writeScript(['a']);
    await render({ date: DATE });
    vi.stubEnv('FAKE_FFMPEG_TEXT', 'half');
    vi.stubEnv('FAKE_FFMPEG_EXIT', '1');
    await expect(render({ date: DATE })).rejects.toThrow(/ffmpeg/);
    expect(read('output', `${DATE}.mp4`)).toBe('video');
  });

  it('keeps the video and the caption it replaces', async () => {
    writeScript(['a']);
    await render({ date: DATE });
    writeScript(['b']);
    vi.stubEnv('FAKE_FFMPEG_TEXT', 'second');
    await render({ date: DATE });
    expect(read('output', `${DATE}.mp4`)).toBe('second');
    expect(read('output', `${DATE}.previous.mp4`)).toBe('video');
    expect(read('output', `${DATE}.txt`)).toContain('https://site.test/b');
    expect(read('output', `${DATE}.previous.txt`)).toContain('https://site.test/a');
  });

  it('finishes two renders of the same day that overlap', async () => {
    writeScript(['a']);
    fs.mkdirSync(file('pair'));
    vi.stubEnv('FAKE_FFMPEG_PAIR', file('pair'));
    await Promise.all([render({ date: DATE }), render({ date: DATE })]);
    expect(fs.readdirSync(file('output')).sort()).toEqual(
      [`${DATE}.mp4`, `${DATE}.previous.mp4`, `${DATE}.previous.txt`, `${DATE}.txt`].sort(),
    );
    expect(read('output', `${DATE}.mp4`)).toBe('video');
  });

  it('never leaves the caption of one script next to the video of another', async () => {
    writeScript(['a']);
    await render({ date: DATE });
    // In the way of a caption written next to the final one.
    fs.mkdirSync(file('output', `${DATE}.txt.new`));
    writeScript(['b']);
    vi.stubEnv('FAKE_FFMPEG_TEXT', 'second');
    await render({ date: DATE }).catch(() => {});
    const story = read('output', `${DATE}.mp4`) === 'second' ? 'b' : 'a';
    expect(read('output', `${DATE}.txt`)).toContain(`https://site.test/${story}`);
  });

  it('leaves the key of a private link out of what is published, and says so', async () => {
    const key = 'demo' + 'only';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeScript([`a?id=12&token=${key}`]);
    const script = JSON.parse(read('cache', 'scripts', `${DATE}.json`)) as object;
    const description = `Read https://site.test/b?token=${key}`;
    fs.writeFileSync(file('cache', 'scripts', `${DATE}.json`), JSON.stringify({ ...script, title: 'T', description }));
    const result = await render({ date: DATE });
    expect(read('output', `${DATE}.txt`)).toContain('https://site.test/a?id=12\n');
    expect(read('output', `${DATE}.txt`) + result.description).not.toContain(key);
    const warned = warn.mock.calls.flat().join('\n');
    expect(warned).toMatch(/site\.test .*"token"/);
    expect(warned).not.toContain(key);
  });

  it('refuses the script of another day', async () => {
    writeScript(['a'], '2026-06-05');
    await expect(render({ date: DATE })).rejects.toThrow(/2026-06-05/);
  });

  it('refuses a script without news, and keeps the prepared items for the next one', async () => {
    publish('a');
    await prepare({ date: DATE });
    writeScript([]);
    const script = JSON.parse(read('cache', 'scripts', `${DATE}.json`)) as object;
    const segments = [{ type: 'intro', hook: 'Today' }];
    fs.writeFileSync(file('cache', 'scripts', `${DATE}.json`), JSON.stringify({ ...script, title: 'T', segments }));
    await expect(render({ date: DATE })).rejects.toThrow(/no news/);
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['a']);
  });

  it('gives the video even when the list of seen items cannot be written', async () => {
    writeScript(['a']);
    fs.mkdirSync(file('folder.db'));
    vi.stubEnv('FEEDREEL_DB_PATH', file('folder.db'));
    const result = await render({ date: DATE });
    expect(fs.readFileSync(result.outputFile, 'utf8')).toBe('video');
  });
});

describe('prepare', () => {
  it('does not offer again what was offered for a finished video', async () => {
    publish('a', 'b');
    await prepare({ date: DATE });
    writeScript(['a']);
    await render({ date: DATE });
    publish('a', 'b', 'c');
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['c']);
  });

  it('offers what arrived after the script was written', async () => {
    publish('a');
    await prepare({ date: DATE });
    writeScript(['a']);
    writtenAt(9, 'cache', 'scripts', `${DATE}.json`);
    publish('a', 'b');
    await prepare({ date: DATE });
    writtenAt(10, 'cache', 'items', `${DATE}.json`);
    await render({ date: DATE });
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['b']);
  });

  it('offers what arrived after the script was written, even when the script is corrected since', async () => {
    publish('a');
    await prepare({ date: DATE });
    writeScript(['a']);
    publish('a', 'b');
    await prepare({ date: DATE });
    publish('a', 'b', 'c');
    await prepare({ date: DATE });
    writtenAt(10, 'cache', 'items', `${DATE}.json`);
    const corrected = { ...(JSON.parse(read('cache', 'scripts', `${DATE}.json`)) as object), title: 'Corrected' };
    fs.writeFileSync(file('cache', 'scripts', `${DATE}.json`), JSON.stringify(corrected));
    writtenAt(11, 'cache', 'scripts', `${DATE}.json`);
    await render({ date: DATE });
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['b', 'c']);
  });

  it('offers what arrived after the script was written, even on the page of an item it shows', async () => {
    publish('news:one');
    await prepare({ date: DATE });
    writeScript(['news']);
    publish('news:one', 'news:two', 'news:three');
    await prepare({ date: DATE });
    await render({ date: DATE });
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['news:three', 'news:two']);
  });

  it('does not repeat an item shown after it left the prepared list', async () => {
    writeScript(['a']);
    publish('b');
    await prepare({ date: DATE });
    await render({ date: DATE });
    publish('a', 'b');
    await prepare({ date: DATE });
    expect(prepared()).toEqual(['b']);
  });

  it('is an error when no feed answers, and keeps the list already prepared', async () => {
    publish('a');
    await prepare({ date: DATE });
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    await expect(prepare({ date: DATE })).rejects.toThrow(/No feed could be read/);
    expect(prepared()).toEqual(['a']);
  });

  it.each(['2026-02-30', '2026-6-1', '../2026-06-06'])('refuses the date %s', async (date) => {
    publish('a');
    await expect(prepare({ date })).rejects.toThrow(/not a date/);
  });
});
