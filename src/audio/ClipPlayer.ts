import type { SongData } from '../types';
import type { DB } from '../store/db';
import type { AudioEngine } from './AudioEngine';

/** Longest clip a round can play; this much audio is kept per prepared song. */
export const MAX_CLIP_SEC = 7;
/** Where clips start by default, as a fraction of the song's length. */
export const DEFAULT_START_FRACTION = 0.35;
/** Just long enough to avoid a click at either edge of a clip. */
const FADE_SEC = 0.005;

export interface Clip {
  songId: string;
  /** position in the original song */
  startSec: number;
  /** only the clip's own samples, so the decoded song can be released */
  buffer: AudioBuffer;
}

export const clipBytes = (clip: Clip): number => clip.buffer.length * clip.buffer.numberOfChannels * 4;

/**
 * Prepares and plays short song clips (Name That Tune). Only one clip plays at
 * a time and only one full song is decoded at a time.
 */
export class ClipPlayer {
  private source: AudioBufferSourceNode | null = null;
  private finish: ((completed: boolean) => void) | null = null;
  private playToken = 0;
  private decodeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private audio: AudioEngine,
    private db: DB,
  ) {}

  /** Cut MAX_CLIP_SEC out of a song. startSec defaults to the 35% mark and is
   *  pulled earlier if needed so a full-length clip fits. */
  prepare(song: SongData, startSec?: number): Promise<Clip> {
    const task = this.decodeQueue.then(() => this.cut(song, startSec));
    this.decodeQueue = task.catch(() => {});
    return task;
  }

  private async cut(song: SongData, startSec?: number): Promise<Clip> {
    const full = await this.audio.decodeSong(song, this.db);
    const rate = full.sampleRate;
    const length = Math.min(full.length, Math.round(MAX_CLIP_SEC * rate));
    const wanted = Math.round((startSec ?? full.duration * DEFAULT_START_FRACTION) * rate);
    const first = Math.max(0, Math.min(wanted, full.length - length));
    const buffer = this.audio.ctx.createBuffer(full.numberOfChannels, length, rate);
    for (let ch = 0; ch < full.numberOfChannels; ch++) {
      // copy (not a view): nothing may keep the full song's samples alive
      buffer.copyToChannel(full.getChannelData(ch).slice(first, first + length), ch);
    }
    return { songId: song.id, startSec: first / rate, buffer };
  }

  /** Play the first lengthSec of a clip, replacing anything already playing.
   *  Resolves true when it plays to the end, false if stopped or replaced. */
  async play(clip: Clip, lengthSec: number): Promise<boolean> {
    this.stop();
    const token = this.playToken;
    await this.audio.ensureRunning();
    if (token !== this.playToken) return false; // superseded while resuming
    const ctx = this.audio.ctx;
    if (ctx.state !== 'running') throw new Error('Audio is blocked — tap a play button again');

    const dur = Math.min(lengthSec, clip.buffer.duration);
    const at = ctx.currentTime + 0.05;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + FADE_SEC);
    gain.gain.setValueAtTime(1, at + dur - FADE_SEC);
    gain.gain.linearRampToValueAtTime(0, at + dur);
    const src = ctx.createBufferSource();
    src.buffer = clip.buffer;
    src.connect(gain).connect(this.audio.master);

    return new Promise<boolean>((resolve) => {
      this.source = src;
      this.finish = resolve;
      src.onended = () => {
        src.disconnect();
        gain.disconnect();
        if (this.source !== src) return;
        this.source = null;
        this.finish = null;
        resolve(true);
      };
      // the end is scheduled on the audio clock, so it stays exact even if the
      // page is busy or in a background tab
      src.start(at, 0, dur);
    });
  }

  stop(): void {
    this.playToken++;
    const src = this.source;
    const finish = this.finish;
    this.source = null;
    this.finish = null;
    if (src) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      src.disconnect();
    }
    finish?.(false);
  }
}
