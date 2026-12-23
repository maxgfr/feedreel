/**
 * Soundtrack assembly (music only — no voice-over).
 *
 * Scene durations are fixed (`cfg.scene`: intro/item/outro). A background track is
 * taken from `cfg.music.track` (or picked from `cfg.music.dir`), then fitted
 * (loop/trim + fade) to the total video duration. A closing "subscribe" outro
 * segment is appended automatically.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { GlobalConfig, RenderedSegment, VideoScript, VideoScriptInput } from '../types';
import { execOrThrow } from '../exec';
import { ensureDir, framesForDuration } from '../util';
import { createLogger } from '../log';
import { pickAccentColor } from '../remotion/theme';

const logger = createLogger('music');

/** Audio extensions recognized for background tracks. */
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.opus']);

/** Whether a track can be used: an interrupted download can leave an empty file. */
function isUsable(file: string): boolean {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat !== undefined && stat.isFile() && stat.size > 0;
}

/**
 * Picks a track from the directory, DETERMINISTICALLY based on `seed` (e.g. the
 * date): variety from one day to the next, yet reproducible.
 * Returns the absolute path, or null if no track is available.
 */
export function pickTrack(dir: string, seed: string): string | null {
  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => AUDIO_EXT.has(path.extname(f).toLowerCase()) && isUsable(path.join(dir, f)))
      .sort();
  } catch {
    return null;
  }
  if (files.length === 0) return null;
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return path.join(dir, files[h % files.length]!);
}

/** ffmpeg filters of the track: volume, and a fade at both ends unless it is set to 0. */
export function musicFilters(totalSec: number, fadeSec: number, volume = 1): string {
  const fade = Math.max(0, Math.min(fadeSec, totalSec / 2));
  // ffmpeg reads a duration of 0 as "not given" and fades for a second.
  if (fade === 0) return `volume=${volume}`;
  const fadeOutStart = (totalSec - fade).toFixed(3);
  return `volume=${volume},afade=t=in:st=0:d=${fade},afade=t=out:st=${fadeOutStart}:d=${fade}`;
}

/**
 * Fits a track to `totalSec`: loops if too short, trims if too long,
 * and applies a fade in/out. Writes a WAV to `outFile`.
 */
export async function fitMusic(
  track: string,
  totalSec: number,
  outFile: string,
  fadeSec: number,
  volume = 1,
): Promise<void> {
  ensureDir(path.dirname(outFile));
  await execOrThrow('ffmpeg', [
    '-y',
    '-stream_loop',
    '-1', // loop the track indefinitely…
    '-i',
    track,
    '-vn', // ignore any cover art (image stream) in the MP3
    '-t',
    totalSec.toFixed(3), // …then trim to the total duration
    '-af',
    musicFilters(totalSec, fadeSec, volume),
    '-ar',
    '44100',
    '-ac',
    '2',
    outFile,
  ]);
}

/**
 * Assembles the soundtrack: fixed scene durations (+ auto outro) and a fitted
 * background track, written to `workDir`. Returns the `VideoScript` ready for Remotion.
 */
export async function assembleMusicVideo(args: {
  script: VideoScriptInput;
  cfg: GlobalConfig;
  date: string;
  workDir: string;
}): Promise<VideoScript> {
  const { script, cfg, date, workDir } = args;
  const { introSec, itemSec, outroSec } = cfg.scene;

  // Fixed durations per segment, then a synthetic "subscribe" outro at the end.
  const segments: RenderedSegment[] = script.segments.map((seg) => {
    const durationSec = seg.type === 'intro' ? introSec : itemSec;
    return { ...seg, durationSec, durationFrames: framesForDuration(durationSec, cfg.fps) };
  });
  segments.push({
    type: 'outro',
    durationSec: outroSec,
    durationFrames: framesForDuration(outroSec, cfg.fps),
  });

  const totalSec = segments.reduce((s, seg) => s + seg.durationSec, 0);

  // Background track: configured fixed track if present, otherwise pick from the dir.
  const fixed = cfg.music.track;
  if (fixed && !isUsable(fixed)) logger.warn(`track not found or empty: ${fixed}. Another one is used.`);
  const track = fixed && isUsable(fixed) ? fixed : pickTrack(cfg.music.dir, date);
  let audioFile = '';
  if (track) {
    audioFile = path.join(workDir, 'music.wav');
    await fitMusic(track, totalSec, audioFile, cfg.music.fadeSec, cfg.music.volume);
    logger.info(`track "${path.basename(track)}" fitted to ${totalSec.toFixed(1)}s`);
  } else {
    logger.warn(
      `no track in ${cfg.music.dir}: the video will have no music. Run "pnpm run setup" or drop an audio file.`,
    );
  }

  return {
    date: script.date,
    title: script.title,
    segments,
    audioFile,
    emoji: cfg.video.emoji,
    label: cfg.video.label,
    // Vary the accent per day for extra punch (reproducible from the date),
    // keeping the configured color in the rotation.
    accentColor: pickAccentColor(date, cfg.video.accentColor),
    uiLabel: cfg.language.uiLabel,
    dateLocale: cfg.language.dateLocale,
    topLabel: cfg.language.topLabel,
    subscribeLabel: cfg.language.subscribeLabel,
    joinLabel: cfg.language.joinLabel,
    subscribeText: cfg.video.subscribeText,
    commentPrompt: script.commentPrompt ?? '',
    fps: cfg.fps,
    width: cfg.width,
    height: cfg.height,
  };
}
