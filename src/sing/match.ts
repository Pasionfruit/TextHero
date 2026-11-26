/** Lenient answer checking: capitals, accents, punctuation and apostrophes are
 *  ignored, and common sung spellings count as their long forms. */

const VARIANTS: Record<string, string> = {
  gonna: 'going to',
  wanna: 'want to',
  gotta: 'got to',
  alright: 'all right',
  cause: 'because',
  cuz: 'because',
  til: 'until',
  till: 'until',
  ok: 'okay',
  ya: 'you',
};

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .flatMap((t) => (VARIANTS[t] ?? (/^\d+$/.test(t) ? NUMBERS[Number(t)] ?? t : t)).split(' '));
}

/** "lovin" and "loving" are the same sung word */
const same = (a: string, b: string): boolean =>
  a === b || (a.endsWith('in') && b === `${a}g`) || (b.endsWith('in') && a === `${b}g`);

/** Which hidden words the answer got right, in order. One missed or extra word
 *  doesn't shift the rest; typing extra words costs a correct word each. */
export function scoreAnswer(hidden: string[], answer: string): boolean[] {
  const perWord = hidden.map(tokens);
  const want = perWord.flat();
  const got = tokens(answer);

  // longest common subsequence, then walk it back to see which words matched
  const dp = Array.from({ length: want.length + 1 }, () => new Array<number>(got.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i--) {
    for (let j = got.length - 1; j >= 0; j--) {
      dp[i][j] = same(want[i], got[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const matched = new Array<boolean>(want.length).fill(false);
  for (let i = 0, j = 0; i < want.length && j < got.length; ) {
    if (same(want[i], got[j])) {
      matched[i] = true;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }

  let at = 0;
  const result = perWord.map((t) => t.length > 0 && matched.slice(at, (at += t.length)).every(Boolean));
  let extra = Math.max(0, got.length - want.length);
  for (let i = result.length - 1; i >= 0 && extra > 0; i--) {
    if (result[i]) {
      result[i] = false;
      extra--;
    }
  }
  return result;
}
