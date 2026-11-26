import type { AppCtx, Screen } from '../app';
import { SegmentPlayer } from '../audio/SegmentPlayer';
import { cutStopMs, isPlayable, LyricData, parseLine, REPLAY_PREROLL_MS } from '../sing/lyrics';
import { scoreAnswer } from '../sing/match';
import type { SongData } from '../types';
import { icon } from '../ui/icons';
import { el, fmtPct, toast } from '../util';

/** how much of the song plays after the last line starts */
const TAIL_SEC = 10;
/** how far ahead of the first line a run starts */
const INTRO_SEC = 6;

type Phase = 'loading' | 'ready' | 'playing' | 'paused' | 'answer' | 'reveal' | 'done';

interface Answered {
  typed: string;
  correct: boolean[];
}

/** Solo karaoke: the song plays, stops before the hidden words, the player
 *  types them, sees the answer, and the line replays. */
export function singScreen(root: HTMLElement, ctx: AppCtx, params: { songId: string }): Screen {
  root.innerHTML = '';
  let song: SongData | null = null;
  let data: LyricData | null = null;
  let player: SegmentPlayer | null = null;
  let gapLines: number[] = [];
  const answers = new Map<number, Answered>();
  let phase: Phase = 'loading';
  /** line currently waiting for / just given an answer */
  let gapAt = -1;
  let pausedAtSec = 0;
  let shownLine = -2;
  let raf = 0;
  let destroyed = false;

  const leave = (): void => ctx.nav('songselect', { mode: 'sing', songId: params.songId });

  const title = el('h1', { class: 'page-title centered' }, 'Sing');
  const progress = el('div', { class: 'muted sing-progress' });
  const stage = el('div', { class: 'sing-stage' });
  const controls = el('div', { class: 'sing-controls' });
  const page = el('div', { class: 'page sing' },
      el('div', { class: 'page-head' },
        el('button', { class: 'btn back-btn', title: 'Back to songs', onclick: leave }, icon('chevronleft', 18)),
        title,
        el('div'),
      ),
      progress,
      stage,
      controls,
  );
  root.append(page);

  // iOS draws the keyboard over the page, so shrink to the part still visible
  const viewport = window.visualViewport;
  const fitKeyboard = (): void => {
    const covered = viewport ? window.innerHeight - viewport.height : 0;
    page.classList.toggle('keyboard-open', covered > 120);
    page.style.height = covered > 120 ? `${viewport!.height - 8}px` : '';
    if (covered > 120) window.scrollTo(0, 0);
  };
  viewport?.addEventListener('resize', fitKeyboard);
  const onVisibility = (): void => {
    if (document.hidden) pause();
  };
  document.addEventListener('visibilitychange', onVisibility);

  const button = (label: string, go: () => void, primary = false): HTMLButtonElement =>
    el('button', { class: 'btn big' + (primary ? ' primary' : ''), onclick: go }, label);

  /** One lyric line. Hidden words stay blank until that line has been answered. */
  function lineView(index: number, cls: string): HTMLElement {
    const row = el('div', { class: `sing-line ${cls}` });
    const line = data!.lines[index];
    if (!line) {
      row.append('♪');
      return row;
    }
    const p = parseLine(line.text);
    const parts: Array<Node | string> = [...p.before];
    if (p.hidden.length) {
      const given = answers.get(index);
      const group = el('span', { class: 'sing-gap' }, p.openGlue);
      p.hidden.forEach((word, i) => {
        if (i) group.append(' ');
        group.append(
          given
            ? el('span', { class: given.correct[i] ? 'word-right' : 'word-wrong' }, word)
            : el('span', { class: 'blank' }, '_____'),
        );
      });
      group.append(p.closeGlue);
      parts.push(group);
    }
    parts.push(...p.after);
    parts.forEach((part, i) => {
      if (i) row.append(' ');
      row.append(part);
    });
    return row;
  }

  function showLines(current: number): void {
    shownLine = current;
    stage.replaceChildren(
      current > 0 ? lineView(current - 1, 'dim') : el('div', { class: 'sing-line dim' }, ' '),
      current < 0 ? el('div', { class: 'sing-line now' }, '♪') : lineView(current, 'now'),
      current + 1 < data!.lines.length ? lineView(current + 1, 'dim') : el('div', { class: 'sing-line dim' }, ' '),
    );
  }

  const lineAt = (sec: number): number => {
    let found = -1;
    data!.lines.forEach((l, i) => {
      if (l.startMs! <= sec * 1000) found = i;
    });
    return found;
  };

  function frame(): void {
    if (destroyed) return;
    if (phase === 'playing' && player?.playing) {
      const now = lineAt(player.heardSec());
      if (now !== shownLine) showLines(now);
    }
    raf = requestAnimationFrame(frame);
  }

  function setProgress(): void {
    const got = [...answers.values()].reduce((n, a) => n + a.correct.filter(Boolean).length, 0);
    const asked = [...answers.values()].reduce((n, a) => n + a.correct.length, 0);
    progress.textContent = `Gap ${Math.min(answers.size + (phase === 'reveal' ? 0 : 1), gapLines.length)} of ${gapLines.length} · ${got}/${asked} words`;
  }

  /** Play from a position up to the next unanswered gap, or to the end. */
  async function playFrom(sec: number): Promise<void> {
    if (!player || !data) return;
    const next = gapLines.find((i) => !answers.has(i));
    const last = data.lines[data.lines.length - 1];
    const stopSec = next != null ? cutStopMs(data.lines[next]) / 1000 : (last.cutMs ?? last.startMs!) / 1000 + TAIL_SEC;
    phase = 'playing';
    shownLine = -2;
    showLines(lineAt(sec));
    setProgress();
    controls.replaceChildren(button('Pause', pause));
    let finished = false;
    try {
      finished = await player.play(sec, stopSec);
    } catch (err) {
      toast((err as Error).message);
      pausedAtSec = sec;
      showPaused();
      return;
    }
    if (!finished || destroyed) return;
    if (next != null) ask(next);
    else results();
  }

  function pause(): void {
    if (phase !== 'playing' || !player) return;
    pausedAtSec = player.heardSec();
    player.stop();
    showPaused();
  }

  function showPaused(): void {
    phase = 'paused';
    controls.replaceChildren(
      button('Resume', () => void playFrom(pausedAtSec), true),
      button('Restart', restart),
      button('Quit', leave),
    );
  }

  function ask(index: number): void {
    phase = 'answer';
    gapAt = index;
    showLines(index);
    setProgress();
    const count = parseLine(data!.lines[index].text).hidden.length;
    const input = el('input', {
      type: 'text',
      class: 'sing-input',
      placeholder: `${count} missing ${count === 1 ? 'word' : 'words'}`,
      autocomplete: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      'aria-label': 'Missing lyrics',
    });
    const form = el('form', { class: 'sing-answer' }, input, el('button', { class: 'btn big primary', type: 'submit' }, 'Submit'));
    form.onsubmit = (e) => {
      e.preventDefault();
      if (phase !== 'answer') return;
      // an empty box is probably an accidental Enter
      if (!input.value.trim()) return void toast('Type your guess, or choose “I don’t know”');
      submit(input.value);
    };
    controls.replaceChildren(form, el('button', { class: 'btn sm', onclick: () => submit('') }, 'I don’t know'));
    input.focus();
  }

  function submit(typed: string): void {
    if (phase !== 'answer') return;
    const hidden = parseLine(data!.lines[gapAt].text).hidden;
    const correct = scoreAnswer(hidden, typed);
    answers.set(gapAt, { typed, correct });
    phase = 'reveal';
    showLines(gapAt);
    setProgress();
    const right = correct.filter(Boolean).length;
    const cont = button('Continue', () => void playFrom(Math.max(0, data!.lines[gapAt].startMs! - REPLAY_PREROLL_MS) / 1000), true);
    controls.replaceChildren(
      el('div', { class: 'sing-verdict' },
        right === correct.length ? 'Correct!' : right ? `${right} of ${correct.length} words` : 'Not quite',
        el('div', { class: 'muted sm' }, typed.trim() ? `You typed: ${typed.trim()}` : 'No answer'),
      ),
      cont,
    );
    // deferred so the Enter that submitted the answer can't also press Continue
    setTimeout(() => phase === 'reveal' && cont.focus(), 250);
  }

  function results(): void {
    phase = 'done';
    const all = gapLines.map((i) => answers.get(i)!);
    const total = all.reduce((n, a) => n + a.correct.length, 0);
    const got = all.reduce((n, a) => n + a.correct.filter(Boolean).length, 0);
    progress.textContent = '';
    stage.replaceChildren(
      el('div', { class: 'sing-score' }, `${got} / ${total} words`),
      el('div', { class: 'muted' }, fmtPct(total ? got / total : 0)),
      el('div', { class: 'sing-recap' },
        ...gapLines.map((i) =>
          el('div', null, lineView(i, 'recap'), el('div', { class: 'muted sm' }, answers.get(i)!.typed.trim() ? `You typed: ${answers.get(i)!.typed.trim()}` : 'No answer')),
        ),
      ),
    );
    controls.replaceChildren(button('Play again', restart, true), button('Song list', leave));
  }

  function restart(): void {
    player?.stop();
    answers.clear();
    gapAt = -1;
    void playFrom(Math.max(0, data!.lines[0].startMs! / 1000 - INTRO_SEC));
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'Escape') return;
    if (phase === 'playing') pause();
    else if (phase === 'paused') void playFrom(pausedAtSec);
    else if (phase === 'ready' || phase === 'done') leave();
  };
  window.addEventListener('keydown', onKey);

  async function load(): Promise<void> {
    const found = await ctx.db.get<SongData>('songs', params.songId);
    const lyrics = await ctx.db.get<LyricData>('lyrics', params.songId);
    if (destroyed) return;
    if (!found || !isPlayable(lyrics)) {
      toast('This song needs lyrics before you can sing it');
      return leave();
    }
    song = found;
    data = lyrics;
    gapLines = data.lines.map((l, i) => (parseLine(l.text).hidden.length ? i : -1)).filter((i) => i >= 0);
    title.textContent = song.title;
    stage.replaceChildren(el('div', { class: 'muted' }, 'Loading song…'));
    try {
      const buffer = await ctx.audio.bufferForSong(song, ctx.db);
      if (destroyed) return;
      player = new SegmentPlayer(ctx.audio, buffer, () => ctx.settings.audioOffsetMs);
    } catch (err) {
      toast(`Could not load the song: ${(err as Error).message}`);
      return leave();
    }
    phase = 'ready';
    stage.replaceChildren(
      el('div', { class: 'muted' }, song.artist),
      el('p', null, `The music stops ${gapLines.length === 1 ? 'once' : `${gapLines.length} times`}. Type the missing words, then press Enter.`),
    );
    const start = button('Start', restart, true);
    controls.replaceChildren(start);
    start.focus();
  }

  void load();
  raf = requestAnimationFrame(frame);

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      player?.stop();
      window.removeEventListener('keydown', onKey);
      viewport?.removeEventListener('resize', fitKeyboard);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
