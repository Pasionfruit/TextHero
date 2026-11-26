import type { AudioEngine } from './AudioEngine';

const FADE_SEC = 0.01;
const LEAD_SEC = 0.05;

/**
 * Plays stretches of one song with the stop scheduled on the audio clock, so
 * karaoke can cut off right before a hidden word. (Checking the time each frame
 * would stop late; suspending the context would also mute every other sound.)
 */
export class SegmentPlayer {
  private source: AudioBufferSourceNode | null = null;
  private finish: ((completed: boolean) => void) | null = null;
  private token = 0;
  private startAt = 0;
  private fromSec = 0;
  private toSec = 0;

  constructor(
    private audio: AudioEngine,
    private buffer: AudioBuffer,
    private audioOffsetMs: () => number,
  ) {}

  get playing(): boolean {
    return !!this.source;
  }

  /** Play fromSec → toSec. Resolves true on reaching toSec, false if stopped. */
  async play(fromSec: number, toSec: number): Promise<boolean> {
    this.stop();
    const token = this.token;
    const from = Math.max(0, Math.min(fromSec, this.buffer.duration));
    const to = Math.max(from, Math.min(toSec, this.buffer.duration));
    this.fromSec = this.toSec = from;
    await this.audio.ensureRunning();
    if (token !== this.token) return false;
    const ctx = this.audio.ctx;
    if (ctx.state !== 'running') throw new Error('Audio is blocked — press the button again');
    this.toSec = to;
    const dur = to - from;
    if (dur <= 0) return true;

    const at = ctx.currentTime + LEAD_SEC;
    const fade = Math.min(FADE_SEC, dur / 2);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + fade);
    gain.gain.setValueAtTime(1, at + dur - fade);
    gain.gain.linearRampToValueAtTime(0, at + dur); // silent exactly at toSec
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(gain).connect(this.audio.master);
    this.startAt = at;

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
      src.start(at, from, dur);
    });
  }

  /** The song position currently reaching the speakers, in seconds. */
  heardSec(): number {
    if (!this.source) return this.toSec;
    const latency = (this.audio.outputLatencyMs() + this.audioOffsetMs()) / 1000;
    const pos = this.fromSec + this.audio.ctx.currentTime - this.startAt - latency;
    return Math.max(this.fromSec, Math.min(pos, this.toSec));
  }

  stop(): void {
    this.token++;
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
