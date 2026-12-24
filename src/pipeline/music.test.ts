import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { musicFilters, pickTrack } from './music';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedreel-music-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('pickTrack', () => {
  it('never picks an empty track', () => {
    fs.writeFileSync(path.join(dir, 'a.mp3'), '');
    expect(pickTrack(dir, 'any')).toBeNull();
    fs.writeFileSync(path.join(dir, 'b.mp3'), 'sound');
    for (const seed of ['a', 'b', 'c', 'd']) expect(pickTrack(dir, seed)).toBe(path.join(dir, 'b.mp3'));
  });
});

describe('vendor-music', () => {
  const names = ['alpha-hydrae-chill-out', 'alpha-hydrae-tired-to-be-wild', 'anonymous420-first-tech', 'bauchamp-jucky'];
  const track = (n: number) => path.join(dir, 'assets', 'music', `${names[n]}.mp3`);

  /** Runs the script in the temporary folder. `answer` stands for the network. */
  function vendor(answer: string): string {
    fs.mkdirSync(path.join(dir, 'scripts'));
    const script = path.join(dir, 'scripts', 'vendor-music.mjs');
    fs.copyFileSync(path.resolve('scripts/vendor-music.mjs'), script);
    const network = path.join(dir, 'network.mjs');
    fs.writeFileSync(network, `globalThis.fetch = async () => ${answer};`);
    return execFileSync(process.execPath, ['--import', pathToFileURL(network).href, script], {
      encoding: 'utf8',
      timeout: 20_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  beforeEach(() => {
    fs.mkdirSync(path.join(dir, 'assets', 'music'), { recursive: true });
    fs.writeFileSync(track(0), '');
    for (const n of [1, 2, 3]) fs.writeFileSync(track(n), Buffer.alloc(10_000, 'o'));
  });

  it('downloads again a track left empty by an interrupted setup, and only that one', () => {
    expect(vendor(`new Response(new Uint8Array(20_000).fill(110))`)).toContain('4/4');
    expect(fs.statSync(track(0)).size).toBe(20_000);
    for (const n of [1, 2, 3]) expect(fs.readFileSync(track(n), 'utf8')).toBe('o'.repeat(10_000));
  });

  it('does not count a track it could not download again as ready', () => {
    expect(vendor(`new Response('', { status: 503 })`)).toContain('3/4');
  });

  it('keeps the credits a person wrote in the note next to the tracks', () => {
    const note = path.join(dir, 'assets', 'music', 'LICENSE.txt');
    fs.writeFileSync(note, 'my-track.mp3: CC BY, by Someone');
    vendor(`new Response('', { status: 503 })`);
    expect(fs.readFileSync(note, 'utf8')).toBe('my-track.mp3: CC BY, by Someone');
  });
});

describe('musicFilters', () => {
  it('fades at both ends, never for more than half of the video', () => {
    expect(musicFilters(10, 1.5, 1)).toBe('volume=1,afade=t=in:st=0:d=1.5,afade=t=out:st=8.500:d=1.5');
    expect(musicFilters(2, 5, 0.5)).toBe('volume=0.5,afade=t=in:st=0:d=1,afade=t=out:st=1.000:d=1');
  });

  it('does not fade when the fade is set to 0', () => {
    expect(musicFilters(10, 0)).toBe('volume=1');
  });
});
