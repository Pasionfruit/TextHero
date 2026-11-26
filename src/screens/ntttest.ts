import type { AppCtx, Screen } from '../app';
import { Clip, clipBytes, ClipPlayer, MAX_CLIP_SEC } from '../audio/ClipPlayer';
import { isBundledSong, LIBRARY_CHANGED_EVENT } from '../store/bundled';
import type { SongData } from '../types';
import { el, fmtDur } from '../util';

const STRESS_ROUNDS = 20;

/** Name That Tune, iteration 0: a bare test bench for clip playback and memory.
 *  Dev builds only — open the dev server with #ntt-test. */
export function nttTestScreen(root: HTMLElement, ctx: AppCtx, _params: any): Screen {
  root.innerHTML = '';
  const player = new ClipPlayer(ctx.audio, ctx.db);

  let songs: SongData[] = [];
  /** songs not yet drawn in this pass through the library */
  let deck: SongData[] = [];
  let current: { song: SongData; clip: Clip } | null = null;
  let next: { song: SongData; clip: Promise<Clip>; ready: Clip | null } | null = null;
  let busy = false;
  let destroyed = false;
  let stressing = false;
  let decodeMs = 0;

  const status = el('div', { class: 'muted' }, 'Loading library…');
  const info = el('div', null, 'No clip loaded.');
  const memory = el('div', { class: 'muted sm' });
  const log = el('pre', { class: 'sm', style: { whiteSpace: 'pre-wrap', maxHeight: '30vh', overflowY: 'auto' } });
  const startIn = el('input', { type: 'number', min: '0', step: '0.5', style: { width: '90px' } });

  const button = (label: string, go: () => void) => el('button', { class: 'btn', onclick: go }, label);
  const playButtons = [1, 3, MAX_CLIP_SEC].map((sec) => button(`Play ${sec}s`, () => void play(sec)));
  const stopBtn = button('Stop', () => {
    stressing = false;
    player.stop();
  });
  const nextBtn = button('Next song', () => void advance());
  const recutBtn = button('Cut from here', () => void recut());
  const stressBtn = button(`Run ${STRESS_ROUNDS}-song test`, () => void stress());

  root.append(
    el('div', { class: 'page' },
      el('h1', { class: 'page-title' }, 'Clip test'),
      status,
      info,
      el('div', { class: 'btn-row' }, ...playButtons, stopBtn, nextBtn),
      el('div', { class: 'btn-row' }, el('label', null, 'Start (seconds) ', startIn), recutBtn),
      el('div', { class: 'btn-row' }, stressBtn, button('Back to menu', () => ctx.nav('menu'))),
      memory,
      log,
    ),
  );

  const say = (line: string): void => {
    log.append(line + '\n');
    log.scrollTop = log.scrollHeight;
  };

  function render(): void {
    const off = busy || stressing;
    for (const b of [...playButtons, recutBtn]) b.disabled = off || !current;
    nextBtn.disabled = off || !songs.length;
    stressBtn.disabled = off || !songs.length;
    if (current) {
      const { song, clip } = current;
      info.textContent = `${song.title} — ${song.artist} (${fmtDur(song.durationMs)}), clip starts at ${clip.startSec.toFixed(1)}s`;
    }
    const held = [current?.clip, next?.ready].filter((c): c is Clip => !!c);
    const mb = held.reduce((sum, c) => sum + clipBytes(c), 0) / 1e6;
    memory.textContent = `Clips held: ${held.length} (${mb.toFixed(1)} MB) · last load wait ${Math.round(decodeMs)} ms`;
  }

  function draw(): SongData {
    if (!deck.length) {
      deck = songs.filter((s) => s.id !== current?.song.id);
      if (!deck.length) deck = songs.slice();
    }
    return deck.splice(Math.floor(Math.random() * deck.length), 1)[0];
  }

  function queueNext(): void {
    const song = draw();
    const entry: NonNullable<typeof next> = { song, clip: player.prepare(song), ready: null };
    next = entry;
    entry.clip.then(
      (clip) => {
        entry.ready = clip;
        if (!destroyed) render();
      },
      () => {}, // reported by whoever awaits it
    );
  }

  /** Move to the prepared song and start preparing the one after it. */
  async function advance(): Promise<boolean> {
    if (busy || !songs.length) return false;
    busy = true;
    player.stop();
    current = null;
    info.textContent = 'Loading clip…';
    render();
    if (!next) queueNext();
    const entry = next!;
    const began = performance.now();
    try {
      const clip = await entry.clip;
      if (destroyed) return false;
      decodeMs = performance.now() - began;
      current = { song: entry.song, clip };
      startIn.value = clip.startSec.toFixed(1);
      next = null;
      queueNext();
      return true;
    } catch (err) {
      next = null;
      info.textContent = 'No clip loaded.';
      say(`Could not load ${entry.song.title}: ${(err as Error).message}`);
      return false;
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  async function recut(): Promise<void> {
    if (busy || !current) return;
    busy = true;
    player.stop();
    render();
    const { song } = current;
    try {
      const clip = await player.prepare(song, Number(startIn.value) || 0);
      current = { song, clip };
      startIn.value = clip.startSec.toFixed(1);
    } catch (err) {
      say(`Could not re-cut ${song.title}: ${(err as Error).message}`);
    } finally {
      busy = false;
      if (!destroyed) render();
    }
  }

  async function play(sec: number): Promise<void> {
    if (!current) return;
    try {
      await player.play(current.clip, sec);
    } catch (err) {
      say((err as Error).message);
    }
  }

  /** Load and play STRESS_ROUNDS songs back to back, one second each. */
  async function stress(): Promise<void> {
    if (stressing || busy) return;
    stressing = true;
    // resume inside the tap itself: phones reject it after a slow load
    void ctx.audio.ensureRunning();
    log.textContent = '';
    let played = 0;
    for (let round = 1; round <= STRESS_ROUNDS && stressing && !destroyed; round++) {
      if (!(await advance())) break;
      const began = ctx.audio.ctx.currentTime;
      let completed = false;
      try {
        completed = await player.play(current!.clip, 1);
      } catch (err) {
        say((err as Error).message);
      }
      if (!completed) break;
      played++;
      const heard = ctx.audio.ctx.currentTime - began;
      say(`${round}. ${current!.song.title}: waited ${Math.round(decodeMs)} ms, played in ${heard.toFixed(2)}s`);
      render();
    }
    stressing = false;
    if (!destroyed) {
      say(`Finished ${played}/${STRESS_ROUNDS}.`);
      render();
    }
  }

  async function loadLibrary(): Promise<void> {
    const all = await ctx.db.songs();
    if (destroyed) return;
    const had = new Set(songs.map((s) => s.id));
    songs = all.filter((s) => isBundledSong(s.id));
    deck.push(...songs.filter((s) => !had.has(s.id)));
    status.textContent = `${songs.length} bundled songs ready${songs.length ? '' : ' — waiting for the first import'}`;
    render();
    if (!current && !busy && songs.length) void advance();
  }

  const onLibrary = (): void => void loadLibrary();
  window.addEventListener(LIBRARY_CHANGED_EVENT, onLibrary);
  render();
  void loadLibrary();

  return {
    destroy() {
      destroyed = true;
      stressing = false;
      player.stop();
      window.removeEventListener(LIBRARY_CHANGED_EVENT, onLibrary);
    },
  };
}
