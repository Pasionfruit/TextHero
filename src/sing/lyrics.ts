/**
 * Karaoke lyric data. A song's lyrics are lines of text; the words to fill in
 * are wrapped in [brackets] (at most one group per line). Times are ms from the
 * start of the audio file — not beats, which depend on each browser's
 * auto-detected BPM.
 */
export interface LyricLine {
  /** e.g. "the quick [brown fox] jumps" */
  text: string;
  /** when the line starts being sung */
  startMs: number | null;
  /** when the first hidden word starts; only used when other words come before it */
  cutMs: number | null;
}

export interface LyricData {
  songId: string;
  lines: LyricLine[];
  updatedIso: string;
}

/** The music stops this much before the marked time, so the first hidden sound
 *  isn't heard when a tap lands slightly late. */
export const CUT_LEAD_MS = 80;
/** Replaying a line starts a little early, for context. */
export const REPLAY_PREROLL_MS = 1500;

export interface ParsedLine {
  before: string[];
  /** empty when the line has nothing to fill in */
  hidden: string[];
  after: string[];
  /** punctuation touching the brackets, e.g. the comma in "[fox]," */
  openGlue: string;
  closeGlue: string;
  error: string | null;
}

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);

export function parseLine(text: string): ParsedLine {
  const plain: ParsedLine = { before: words(text), hidden: [], after: [], openGlue: '', closeGlue: '', error: null };
  const opens = text.split('[').length - 1;
  const closes = text.split(']').length - 1;
  if (!opens && !closes) return plain;
  const m = /^([^[\]]*)\[([^[\]]*)\]([^[\]]*)$/.exec(text);
  if (opens !== 1 || closes !== 1 || !m) return { ...plain, error: 'use one [ ] pair per line' };
  let [, head, inside, tail] = m;
  const openGlue = /[^\s\p{L}\p{N}]*$/u.exec(head)![0];
  head = head.slice(0, head.length - openGlue.length);
  const closeGlue = /^[^\s\p{L}\p{N}]*/u.exec(tail)![0];
  tail = tail.slice(closeGlue.length);
  const hidden = words(inside).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!hidden.length) return { ...plain, error: 'the brackets are empty' };
  return { before: words(head), hidden, after: words(tail), openGlue, closeGlue, error: null };
}

export const plainText = (text: string): string => text.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();

export const hasGap = (line: LyricLine): boolean => parseLine(line.text).hidden.length > 0;

/** A gap that starts partway through a line needs its own time. */
export const needsCut = (line: LyricLine): boolean => {
  const p = parseLine(line.text);
  return p.hidden.length > 0 && p.before.length > 0;
};

/** Where the music stops for a gap line (already includes the safety lead). */
export const cutStopMs = (line: LyricLine): number =>
  Math.max(0, (needsCut(line) ? line.cutMs! : line.startMs!) - CUT_LEAD_MS);

/** Everything still keeping these lyrics from being playable; empty = ready. */
export function lyricProblems(lines: LyricLine[]): string[] {
  const out: string[] = [];
  if (!lines.length) return ['Add some lyric lines.'];
  let gaps = 0;
  let previous = -1;
  lines.forEach((line, i) => {
    const n = `Line ${i + 1}`;
    const p = parseLine(line.text);
    if (p.error) out.push(`${n}: ${p.error}.`);
    if (p.hidden.length) gaps++;
    if (line.startMs == null) {
      out.push(`${n} has no start time.`);
      return;
    }
    if (line.startMs <= previous) out.push(`${n} must start after the line before it.`);
    previous = line.startMs;
    if (needsCut(line)) {
      if (line.cutMs == null) out.push(`${n} has no time for its hidden words.`);
      else {
        const next = lines[i + 1]?.startMs;
        if (line.cutMs <= line.startMs || (next != null && line.cutMs >= next)) {
          out.push(`${n}: the hidden words must start after the line does and before the next line.`);
        }
        previous = Math.max(previous, line.cutMs);
      }
    }
  });
  if (!gaps) out.push('Put [brackets] around the words to hide in at least one line.');
  return out;
}

export const isPlayable = (data: LyricData | undefined): data is LyricData => !!data && !lyricProblems(data.lines).length;

/** Turn edited text back into lines, keeping the times of lines whose words
 *  didn't change. Moving a line's brackets clears only its hidden-word time. */
export function linesFromText(text: string, previous: LyricLine[]): LyricLine[] {
  let from = 0;
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((raw) => {
      const found = previous.findIndex((p, i) => i >= from && plainText(p.text) === plainText(raw));
      if (found < 0) return { text: raw, startMs: null, cutMs: null };
      from = found + 1;
      const old = previous[found];
      const sameGap = parseLine(old.text).before.length === parseLine(raw).before.length && hasGap(old);
      return { text: raw, startMs: old.startMs, cutMs: sameGap ? old.cutMs : null };
    });
}

/** Read an exported lyric file; throws on anything that isn't one. */
export function readLyricFile(json: string): { songId: string; lines: LyricLine[] } {
  const data = JSON.parse(json);
  if (!data || !Array.isArray(data.lines)) throw new Error('Not a lyric file');
  const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const lines = data.lines.map((l: any): LyricLine => {
    if (typeof l?.text !== 'string') throw new Error('Not a lyric file');
    return { text: l.text.replace(/\s*\n\s*/g, ' ').trim(), startMs: time(l.startMs), cutMs: time(l.cutMs) };
  });
  return { songId: String(data.songId ?? ''), lines: lines.filter((l: LyricLine) => l.text) };
}
