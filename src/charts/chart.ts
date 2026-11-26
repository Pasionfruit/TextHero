import type { ChartData, Difficulty, GameMode, NoteData, RuntimeNote, SongData } from '../types';
import { DEMO_BEATS, DEMO_BPM, DEMO_OFFSET_MS, DEMO_TAIL_SEC, demoEvents } from '../audio/demoSong';
import { clamp, mulberry32, uid } from '../util';

export const beatToMs = (song: SongData, beat: number): number => song.offsetMs + (beat * 60000) / song.bpm;
export const msToBeat = (song: SongData, ms: number): number => ((ms - song.offsetMs) * song.bpm) / 60000;

export function compileNotes(song: SongData, chart: ChartData): RuntimeNote[] {
  return chart.notes
    .slice()
    .sort((a, b) => a.beat - b.beat || a.lane - b.lane)
    .map((n, i) => ({
      id: i,
      lane: n.lane,
      tMs: beatToMs(song, n.beat),
      endMs: beatToMs(song, n.beat + n.durBeats),
      state: 'pending' as const,
    }));
}

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const QWERTY_ROWS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

/** Map a letter lane (0–25) to a display column, spread by physical keyboard position. */
export function letterColumn(letterLane: number, cols: number): number {
  const ch = LETTERS[letterLane] ?? 'A';
  for (const row of QWERTY_ROWS) {
    const i = row.indexOf(ch);
    if (i >= 0) return clamp(Math.round((i / (row.length - 1)) * (cols - 1)), 0, cols - 1);
  }
  return 0;
}

export function laneCountOf(chart: ChartData): number {
  if (chart.mode === 'five') return chart.lanes ?? 5;
  if (chart.mode === 'letters') return 26;
  return Math.max(1, chart.keys.length);
}

export const modeLabel = (m: GameMode): string => (m === 'five' ? '5K' : m === 'keyboard' ? 'KB' : 'ABC');
export const modeName = (m: GameMode): string => (m === 'five' ? 'Five-Key' : m === 'keyboard' ? 'Keyboard' : 'Letters');

export const chartLabel = (c: ChartData): string => (c.lanes === 4 ? '4K' : modeLabel(c.mode));
export const chartModeName = (c: ChartData): string => (c.lanes === 4 ? 'Four-Key' : modeName(c.mode));

/** Suffix on a four-lane chart's id, so its scores get their own leaderboard. */
export const FOUR_LANE_SUFFIX = '-4k';
/** closest two notes may follow each other in one lane when a note is moved there */
const MOVE_GAP_BEATS = 0.2;

/**
 * The four-lane version of a five-key chart. The four outer lanes keep their
 * notes; each middle-lane note moves to whichever nearby lane has the most
 * room, and is dropped only if every lane is busy (it was part of a big chord).
 * Must stay deterministic: every phone has to build the identical chart, since
 * they share a leaderboard. Changing these rules should change the suffix.
 */
export function toFourLane(chart: ChartData): ChartData {
  if (chart.mode !== 'five' || chart.lanes === 4) return chart;
  const sorted = chart.notes.slice().sort((a, b) => a.beat - b.beat || a.lane - b.lane);
  const notes: NoteData[] = sorted.filter((n) => n.lane !== 2).map((n) => ({ ...n, lane: n.lane > 2 ? n.lane - 1 : n.lane }));

  /** beats of free space around a note if put in this lane; negative = overlap */
  const room = (note: NoteData, lane: number): number => {
    let space = Infinity;
    for (const other of notes) {
      if (other.lane !== lane) continue;
      const gap = Math.max(other.beat - (note.beat + note.durBeats), note.beat - (other.beat + other.durBeats));
      space = Math.min(space, gap);
    }
    return space;
  };
  for (const note of sorted.filter((n) => n.lane === 2)) {
    // the two middle lanes first; the outer two only if both are busy
    for (const choices of [[1, 2], [0, 3]]) {
      const [a, b] = choices.map((lane) => ({ lane, space: room(note, lane) }));
      const best = b.space > a.space ? b : a;
      if (best.space >= MOVE_GAP_BEATS - 1e-6) {
        notes.push({ ...note, lane: best.lane });
        break;
      }
    }
  }
  notes.sort((a, b) => a.beat - b.beat || a.lane - b.lane);
  return { ...chart, id: chart.id + FOUR_LANE_SUFFIX, lanes: 4, notes };
}

/** What a device can play: phones get four-lane versions of the five-key charts
 *  (keyboard and letters charts need a real keyboard). */
export const chartsForDevice = (charts: ChartData[], phone: boolean): ChartData[] =>
  phone ? charts.filter((c) => c.mode === 'five').map(toFourLane) : charts;

/** Keyboard bindings for a four-lane chart: the five keys without the middle one. */
export const fourLaneCodes = (codes: string[]): string[] => codes.filter((_, i) => i !== 2);

export const SPAM_SECTION_BEATS = 8;

/** Give a chart one mash-for-points section (~65% in, snapped to a measure),
 *  clearing any regular notes that fall inside it. */
export function applySpamSection(chart: ChartData, totalBeats: number): void {
  const start = Math.round((totalBeats * 0.65) / 4) * 4;
  if (start < 4 || start + SPAM_SECTION_BEATS >= totalBeats - 2) return; // song too short
  chart.spam = [{ beat: start, durBeats: SPAM_SECTION_BEATS }];
  chart.notes = chart.notes.filter(
    (n) => n.beat + n.durBeats < start - 0.05 || n.beat > start + SPAM_SECTION_BEATS + 0.05,
  );
}

export function makeEmptyChart(songId: string, mode: GameMode, difficulty: Difficulty): ChartData {
  return {
    id: uid(),
    songId,
    mode,
    difficulty,
    keys: mode === 'keyboard' ? ['A', 'S', 'D', 'F', 'J', 'K', 'L', ';'] : [],
    notes: [],
  };
}

export const DEMO_SONG_ID = 'demo-song';

export function demoSongData(): SongData {
  return {
    id: DEMO_SONG_ID,
    title: 'Neon Circuit',
    artist: 'Type-to-Beat (built-in)',
    genre: 'Synthwave',
    bpm: DEMO_BPM,
    offsetMs: DEMO_OFFSET_MS,
    audioId: null,
    durationMs: DEMO_OFFSET_MS + (DEMO_BEATS * 60000) / DEMO_BPM + DEMO_TAIL_SEC * 1000,
  };
}

/** midi pitch → lane, spreading the pentatonic run across the lanes. */
function melodyLane(midi: number, laneCount: number): number {
  return clamp(Math.round(((midi - 57) / 15) * (laneCount - 1)), 0, laneCount - 1);
}

interface Placer {
  notes: NoteData[];
}

function makePlacer(_laneCount: number): Placer {
  return { notes: [] };
}

const MIN_GAP_BEATS = 0.24;

/** Insertion-order independent: rejects anything overlapping an existing note (incl. hold spans) in the lane. */
function place(p: Placer, beat: number, lane: number, durBeats = 0): boolean {
  for (const n of p.notes) {
    if (n.lane !== lane) continue;
    if (beat + durBeats + MIN_GAP_BEATS > n.beat && n.beat + n.durBeats + MIN_GAP_BEATS > beat) return false;
  }
  p.notes.push({ beat, lane, durBeats });
  return true;
}

export function buildDemoCharts(): ChartData[] {
  const ev = demoEvents();
  const charts: ChartData[] = [];

  const build = (difficulty: Difficulty): ChartData => {
    const p = makePlacer(5);
    const dense = difficulty === 'hard' || difficulty === 'expert';

    for (const b of ev.kicks) {
      if (difficulty === 'easy' && b % 1 !== 0) continue;
      place(p, b, b % 2 === 0 ? 0 : 4);
    }
    for (const b of ev.snares) {
      place(p, b, 2);
      if (dense && b % 4 === 3) place(p, b, 1); // chord accent on bar-end snare
      if (difficulty === 'expert' && b % 4 === 1) place(p, b, 3);
    }
    if (difficulty !== 'easy') {
      for (const m of ev.melody) {
        const lane = melodyLane(m.midi, 5);
        const dur = m.len >= 1.5 ? m.len : 0; // long melody notes become holds
        place(p, m.beat, lane, dur);
      }
    }
    if (dense) {
      for (const b of ev.hats) {
        if (b % 1 === 0) continue; // on-beat hats would chord with every kick/snare
        if (difficulty === 'hard' && b % 2 !== 0.5) continue; // hard: every other offbeat
        place(p, b, b % 4 < 2 ? 1 : 3);
      }
    }
    return {
      id: `demo-five-${difficulty}`,
      songId: DEMO_SONG_ID,
      mode: 'five',
      difficulty,
      keys: [],
      notes: p.notes.sort((a, b) => a.beat - b.beat || a.lane - b.lane),
    };
  };

  charts.push(build('easy'), build('medium'), build('hard'), build('expert'));

  // Full-keyboard chart: melody spread across home-row letters, kicks anchored on A.
  const keys = ['A', 'S', 'D', 'F', 'J', 'K', 'L', ';'];
  const kp = makePlacer(keys.length);
  for (const b of ev.kicks) if (b % 1 === 0) place(kp, b, 0);
  for (const m of ev.melody) {
    const lane = 1 + clamp(Math.round(((m.midi - 57) / 15) * (keys.length - 2)), 0, keys.length - 2);
    place(kp, m.beat, lane, m.len >= 1.5 ? m.len : 0);
  }
  charts.push({
    id: 'demo-kb-medium',
    songId: DEMO_SONG_ID,
    mode: 'keyboard',
    difficulty: 'medium',
    keys,
    notes: kp.notes.sort((a, b) => a.beat - b.beat || a.lane - b.lane),
  });

  charts.push(
    buildLetterChart('medium', 'ASDFGHJKLERTUIO', 'demo-letters-medium', 0xfeed),
    buildLetterChart('hard', LETTERS, 'demo-letters-hard', 0xbeef),
  );

  for (const c of charts) applySpamSection(c, DEMO_BEATS);
  return charts;
}

/** Letters mode: pick which letter falls for each musical event, keeping letters
 *  and display columns from repeating too quickly so charts stay readable. */
function buildLetterChart(difficulty: Difficulty, pool: string, id: string, seed: number): ChartData {
  const ev = demoEvents();
  const rng = mulberry32(seed);
  const notes: NoteData[] = [];
  const lastByLetter = new Map<number, number>();
  const lastByCol = new Map<number, number>();

  const events: Array<{ beat: number; dur: number }> = [];
  for (const b of ev.kicks) if (b % 1 === 0) events.push({ beat: b, dur: 0 });
  for (const m of ev.melody) events.push({ beat: m.beat, dur: m.len >= 1.5 ? m.len : 0 });
  if (difficulty === 'hard' || difficulty === 'expert') for (const b of ev.snares) events.push({ beat: b, dur: 0 });
  events.sort((a, b) => a.beat - b.beat);

  // one letter at a time: coincident events (kick + melody) collapse to a single
  // note, and the wider hard/expert pool gets extra room to find the key
  const minGap = difficulty === 'hard' || difficulty === 'expert' ? 0.45 : 0.25;
  let lastBeat = -9;
  for (const e of events) {
    if (e.beat - lastBeat < minGap) continue;
    for (let attempt = 0; attempt < 14; attempt++) {
      const ch = pool[Math.floor(rng() * pool.length)];
      const lane = LETTERS.indexOf(ch);
      const col = letterColumn(lane, 5);
      if (e.beat - (lastByLetter.get(lane) ?? -9) >= 0.9 && e.beat - (lastByCol.get(col) ?? -9) >= 0.45) {
        notes.push({ beat: e.beat, lane, durBeats: e.dur });
        lastByLetter.set(lane, e.beat + e.dur);
        lastByCol.set(col, e.beat + e.dur);
        lastBeat = e.beat;
        break;
      }
    }
  }

  return {
    id,
    songId: DEMO_SONG_ID,
    mode: 'letters',
    difficulty,
    keys: [],
    notes: notes.sort((a, b) => a.beat - b.beat || a.lane - b.lane),
  };
}
