import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, PROJECT_ROOT } from './index';
import { loadAppConfig, resetAppConfigCache } from './load';

describe('configuration', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedreel-config-'));
    resetAppConfigCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetAppConfigCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function use(text: string): string {
    const file = path.join(dir, 'feedreel.yaml');
    fs.writeFileSync(file, text);
    vi.stubEnv('FEEDREEL_CONFIG', file);
    return file;
  }

  it('reads the example of the repository', () => {
    vi.stubEnv('FEEDREEL_CONFIG', path.join(PROJECT_ROOT, 'config', 'feedreel.example.yaml'));
    expect(loadConfig()).toMatchObject({ fps: 30, width: 1080, height: 1920 });
  });

  it('names the file and the fields that are wrong', () => {
    const file = use('format: { width: 1080, height: 1920, fps: fast }\nfeeds: []\n');
    let message = '';
    try {
      loadAppConfig();
    } catch (e) {
      message = String(e);
    }
    expect(message).toContain(file);
    expect(message).toMatch(/format\.fps: .+ ; .*feeds: /s);
  });

  it('names the file when it is not YAML', () => {
    const file = use('format: { width: 1080');
    expect(() => loadAppConfig()).toThrow(file);
  });

  it('does not quote the address of a feed when the YAML is wrong', () => {
    const key = 'abc' + '123';
    use(`feeds:\n  - "https://feed.test/${key}/rss\n`);
    let message = '';
    try {
      loadAppConfig();
    } catch (e) {
      message = String(e);
    }
    expect(message).toMatch(/line \d+/);
    expect(message).not.toContain(key);
  });

  it.each(['0', '-30', '30fps', '29.97'])('refuses %s frames per second', (fps) => {
    vi.stubEnv('FEEDREEL_CONFIG', path.join(PROJECT_ROOT, 'config', 'feedreel.example.yaml'));
    vi.stubEnv('FEEDREEL_FPS', fps);
    expect(() => loadConfig()).toThrow(/FEEDREEL_FPS/);
  });
});
