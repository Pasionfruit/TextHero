import type { AppCtx, Screen } from '../app';
import { SegmentPlayer } from '../audio/SegmentPlayer';
import {
  cutStopMs, hasGap, isPlayable, linesFromText, LyricData, LyricLine, lyricProblems, needsCut, parseLine, readLyricFile,
} from '../sing/lyrics';
import type { SongData } from '../types';
import { icon } from '../ui/icons';
import { download, el, fmtTime, toast } from '../util';

const NUDGE_MS = 100;

interface Mark {
  line: number;
  field: 'startMs' | 'cutMs';
}

/** Add a song's lyrics: paste them, bracket the words to hide, then tap along
 *  to time each line. Saved in this browser only. */
export function lyricEditorScreen(root: HTMLElement, ctx: AppCtx, params: { songId: string }): Screen {
  root.innerHTML = '';
  let song: SongData | null = null;
  let player: SegmentPlayer | null = null;
  let lines: LyricLine[] = [];
  let dirty = false;
  let destroyed = false;
  /** marks still to tap while timing; null = not timing */
  let queue: Mark[] | null = null;
  let done: Mark[] = [];
  let raf = 0;

  const leave = (): void => {
    if (dirty && !confirm('Leave without saving your lyric changes?')) return;
    ctx.nav('songselect', { mode: 'sing', songId: params.songId });
  };

  const title = el('h1', { class: 'page-title centered' }, 'Lyrics');
  const textIn = el('textarea', {
    class: 'lyric-text',
    rows: '10',
    spellcheck: 'false',
    placeholder: 'One sung line per row. Put [brackets] around the words to hide, like:\nthis is the [missing part] of a line',
  });
  const problemsBox = el('div', { class: 'lyric-problems' });
  const listBox = el('div', { class: 'lyric-list' });
  const timerLabel = el('span', { class: 'muted sm lyric-clock' });
  const nextLabel = el('div', { class: 'lyric-next' });

  const startBtn = el('button', { class: 'btn primary', onclick: () => void startTiming(0) }, 'Start timing');
  const tapBtn = el('button', { class: 'btn big primary', onpointerdown: (e: Event) => { e.preventDefault(); tap(); } }, 'Tap (Space)');
  const undoBtn = el('button', { class: 'btn', onclick: () => undoTap() }, 'Undo tap');
  const stopBtn = el('button', { class: 'btn', onclick: () => stopTiming() }, 'Stop');
  const timingRow = el('div', { class: 'btn-row' });

  const saveBtn = el('button', { class: 'btn primary', onclick: () => void save() }, 'Save');
  const tryBtn = el('button', {
    class: 'btn',
    onclick: async () => {
      await save();
      ctx.nav('sing', { songId: params.songId });
    },
  }, 'Save & sing');
  const fileIn = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });

  root.append(
    el('div', { class: 'page' },
      el('div', { class: 'page-head' },
        el('button', { class: 'btn back-btn', title: 'Back to songs', onclick: leave }, icon('chevronleft', 18)),
        title,
        el('div'),
      ),
      el('div', { class: 'panel' },
        el('h3', null, '1 · Lyrics'),
        textIn,
        el('div', { class: 'muted sm' }, 'One bracket pair per line. 3–5 hidden spots make a good round. Saved only in this browser.'),
      ),
      el('div', { class: 'panel' },
        el('h3', null, '2 · Timing'),
        el('div', { class: 'muted sm' }, 'Press Start, then tap the moment each line begins. For a line with hidden words, tap again when the first hidden word begins.'),
        nextLabel,
        timingRow,
        timerLabel,
      ),
      el('div', { class: 'panel' },
        el('h3', null, '3 · Check'),
        el('div', { class: 'muted sm' }, 'Preview each cut. If you hear any of a hidden word, move its time earlier.'),
        listBox,
      ),
      problemsBox,
      el('div', { class: 'btn-row' },
        saveBtn,
        tryBtn,
        el('button', {
          class: 'btn',
          onclick: () => download(`${song?.title ?? 'lyrics'}.lyrics.json`, JSON.stringify({ songId: params.songId, lines }, null, 2)),
        }, 'Export'),
        el('button', { class: 'btn', onclick: () => fileIn.click() }, 'Import'),
        fileIn,
      ),
    ),
  );

  function changed(): void {
    dirty = true;
    render();
  }

  textIn.oninput = () => {
    lines = linesFromText(textIn.value, lines);
    changed();
  };

  fileIn.onchange = async () => {
    const f = fileIn.files?.[0];
    fileIn.value = '';
    if (!f) return;
    try {
      const imported = readLyricFile(await f.text());
      if (imported.songId && imported.songId !== params.songId && !confirm('This file was made for a different song. Import it anyway?')) return;
      if (lines.length && !confirm('Replace the current lyrics?')) return;
      stopTiming();
      lines = imported.lines;
      textIn.value = lines.map((l) => l.text).join('\n');
      changed();
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`);
    }
  };

  async function save(): Promise<void> {
    const data: LyricData = { songId: params.songId, lines, updatedIso: new Date().toISOString() };
    await ctx.db.put('lyrics', data);
    dirty = false;
    toast(isPlayable(data) ? 'Saved — ready to sing' : 'Draft saved');
    render();
  }

  const label = (m: Mark): string => {
    const p = parseLine(lines[m.line].text);
    return m.field === 'startMs'
      ? `Tap when line ${m.line + 1} starts: “${lines[m.line].text}”`
      : `Tap when the hidden words start: “${p.hidden.join(' ')}”`;
  };

  async function startTiming(fromLine: number): Promise<void> {
    if (!player) return void toast('The song is still loading');
    if (!lines.length) return void toast('Add some lyrics first');
    if (lines.some((l) => parseLine(l.text).error)) return void toast('Fix the bracket errors first');
    stopTiming();
    // re-timing from a line clears it and everything after it
    for (const line of lines.slice(fromLine)) line.startMs = line.cutMs = null;
    queue = lines.flatMap((l, i): Mark[] => {
      if (i < fromLine) return [];
      const marks: Mark[] = [{ line: i, field: 'startMs' }];
      if (needsCut(l)) marks.push({ line: i, field: 'cutMs' });
      return marks;
    });
    done = [];
    changed();
    (document.activeElement as HTMLElement | null)?.blur();
    const before = lines[fromLine - 1];
    const fromSec = before?.startMs != null ? before.startMs / 1000 : 0;
    try {
      const reachedEnd = await player.play(fromSec, Infinity);
      if (reachedEnd && !destroyed) stopTiming();
    } catch (err) {
      toast((err as Error).message);
      stopTiming();
    }
  }

  function tap(): void {
    if (!queue?.length || !player?.playing) return;
    const mark = queue.shift()!;
    const ms = Math.round(player.heardSec() * 1000);
    lines[mark.line][mark.field] = ms;
    done.push(mark);
    if (!queue.length) {
      toast('All lines timed — now check the cuts below');
      stopTiming();
    }
    changed();
  }

  function undoTap(): void {
    const mark = done.pop();
    if (!mark || !queue) return;
    lines[mark.line][mark.field] = null;
    queue.unshift(mark);
    changed();
  }

  function stopTiming(): void {
    player?.stop();
    if (queue === null) return;
    queue = null;
    done = [];
    render();
  }

  function preview(line: LyricLine, cut: boolean): void {
    if (!player || line.startMs == null) return;
    stopTiming();
    const i = lines.indexOf(line);
    const nextStart = lines[i + 1]?.startMs;
    const toMs = cut ? cutStopMs(line) : nextStart ?? line.startMs + 5000;
    const fromMs = cut ? Math.min(line.startMs, toMs - 2500) : line.startMs;
    void player.play(Math.max(0, fromMs) / 1000, toMs / 1000).catch((err) => toast((err as Error).message));
  }

  function timeControl(line: LyricLine, field: Mark['field'], name: string): HTMLElement {
    const value = line[field];
    const nudge = (by: number) => {
      line[field] = Math.max(0, line[field]! + by);
      changed();
    };
    return el('span', { class: 'lyric-time' },
      el('span', { class: 'muted sm' }, `${name} ${value == null ? '—' : fmtTime(value)}`),
      el('button', { class: 'btn sm', title: `${name}: 0.1s earlier`, disabled: value == null || !!queue, onclick: () => nudge(-NUDGE_MS) }, '−'),
      el('button', { class: 'btn sm', title: `${name}: 0.1s later`, disabled: value == null || !!queue, onclick: () => nudge(NUDGE_MS) }, '+'),
    );
  }

  function render(): void {
    const timing = queue !== null;
    textIn.disabled = timing;
    timingRow.replaceChildren(...(timing ? [tapBtn, undoBtn, stopBtn] : [startBtn]));
    startBtn.disabled = !player;
    startBtn.textContent = player ? 'Start timing' : 'Loading song…';
    undoBtn.disabled = !done.length;
    nextLabel.textContent = queue?.length ? label(queue[0]) : '';

    listBox.replaceChildren(
      ...lines.map((line, i) => {
        const ready = line.startMs != null && (!needsCut(line) || line.cutMs != null);
        return el('div', { class: 'lyric-row' + (queue?.[0]?.line === i ? ' active' : '') },
          el('div', { class: 'lyric-words' }, `${i + 1}. ${line.text}`),
          el('div', { class: 'lyric-tools' },
            timeControl(line, 'startMs', 'Line'),
            needsCut(line) && timeControl(line, 'cutMs', 'Hidden'),
            el('button', { class: 'btn sm', disabled: line.startMs == null || timing, onclick: () => preview(line, false) }, 'Play line'),
            hasGap(line) && el('button', { class: 'btn sm', disabled: !ready || timing, onclick: () => preview(line, true) }, 'Preview cut'),
            el('button', {
              class: 'btn sm',
              disabled: timing || (i > 0 && lines[i - 1].startMs == null),
              onclick: () => void startTiming(i),
            }, 'Re-time from here'),
          ),
        );
      }),
    );

    const problems = lyricProblems(lines);
    problemsBox.className = 'lyric-problems' + (problems.length ? '' : ' ok');
    problemsBox.replaceChildren(
      ...(problems.length
        ? [...problems.slice(0, 4), problems.length > 4 ? `…and ${problems.length - 4} more.` : ''].filter(Boolean).map((p) => el('div', { class: 'muted sm' }, p))
        : [el('div', { class: 'sm' }, 'Ready to sing.')]),
    );
    tryBtn.disabled = !!problems.length || timing;
    saveBtn.disabled = timing;
  }

  const onKey = (e: KeyboardEvent): void => {
    if (queue === null) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) tap();
    } else if (e.code === 'Escape') stopTiming();
    else if (e.code === 'Backspace') {
      e.preventDefault();
      undoTap();
    }
  };
  window.addEventListener('keydown', onKey);

  function tick(): void {
    if (destroyed) return;
    timerLabel.textContent = player?.playing ? `Song time ${fmtTime(player.heardSec() * 1000)}` : '';
    raf = requestAnimationFrame(tick);
  }

  async function load(): Promise<void> {
    song = (await ctx.db.get<SongData>('songs', params.songId)) ?? null;
    const saved = await ctx.db.get<LyricData>('lyrics', params.songId);
    if (destroyed) return;
    if (!song) return ctx.nav('songselect', { mode: 'sing' });
    title.textContent = `Lyrics · ${song.title}`;
    lines = saved ? saved.lines.map((l) => ({ ...l })) : [];
    textIn.value = lines.map((l) => l.text).join('\n');
    render();
    try {
      const buffer = await ctx.audio.bufferForSong(song, ctx.db);
      if (destroyed) return;
      player = new SegmentPlayer(ctx.audio, buffer, () => ctx.settings.audioOffsetMs);
      render();
    } catch (err) {
      toast(`Could not load the song: ${(err as Error).message}`);
    }
  }

  void load();
  raf = requestAnimationFrame(tick);

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      player?.stop();
      window.removeEventListener('keydown', onKey);
    },
  };
}
