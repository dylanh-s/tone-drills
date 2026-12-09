// Pure drill logic, ported from tone_drill.py.

import {
  ALL_PAIRS,
  LUCIA_DOUBLE_CHANCE,
  LUCIA_OPTIONS,
  LUCIA_WORDS,
  NAMES,
  SPEED_TAG,
  VOICES,
} from "./data.js";
import { Rng } from "./rng.js";
import { COMPARE } from "./compareData.js";

export type Verdict = "correct" | "sandhi" | "wrong";

export interface Option {
  pair: string;
  word: string;
}

export interface Question {
  word: string;
  answer: string;
  userAnswer: string | null;
  correct: boolean | null;
  result?: Verdict;
  options: Option[];
  selIdx?: number;
}

/** '2-4' -> '24', '3-5' -> '35'. Strips any non-digit. */
export function toneDigits(pair: string): string {
  return pair.replace(/\D/g, "");
}

/** Score a guess against the underlying answer.
 *  A 3-3 item guessed as 2-3 is flagged 'sandhi' (sounds right, not counted). */
export function judge(answerPair: string, guessPair: string): Verdict {
  const a = toneDigits(answerPair);
  const g = toneDigits(guessPair);
  if (g === a) return "correct";
  if (a === "33" && g === "23") return "sandhi";
  return "wrong";
}

/** Deterministically choose a voice for `word` from the first `numVoices`.
 *  With numVoices === 1 this is always VOICES[0], mirroring the CLI. */
export function pickVoice(word: string, numVoices: number, seed: number): string {
  const n = Math.max(1, Math.min(numVoices, VOICES.length));
  if (n === 1) return VOICES[0];
  // Deterministic per (word, n, seed): a fresh seeded draw, so the voice is
  // stable across renders but shifts when the count changes.
  return VOICES[new Rng(`${word}|${n}|${seed}`).int(n)];
}

/** Cache path (relative URL) for a clip at the fixed speed and a given voice. */
export function questionClip(word: string, voice: string, frame = false): string {
  const name = frame ? `${word}_frame.mp3` : `${word}.mp3`;
  return `questions/${SPEED_TAG}/${voice}/${encodeURIComponent(name)}`;
}

// -- compare mode ("hear your tones") -----------------------------------
// Play the drill word's own syllables spoken with the guessed tone pair.
// Clips are keyed by pinyin and synthesized up front (see tools/build_compare.py
// and `tone_drill.py --mode compare`).

const TONE_MARKS: Record<string, string[]> = {
  a: ["a", "ā", "á", "ǎ", "à", "a"],
  e: ["e", "ē", "é", "ě", "è", "e"],
  i: ["i", "ī", "í", "ǐ", "ì", "i"],
  o: ["o", "ō", "ó", "ǒ", "ò", "o"],
  u: ["u", "ū", "ú", "ǔ", "ù", "u"],
  v: ["ü", "ǖ", "ǘ", "ǚ", "ǜ", "ü"],
};

/** A toneless pinyin syllable + tone digit (1–5) -> tone-marked pinyin.
 *  '5' (neutral) renders without a mark. Vowel choice follows the standard
 *  rule: a, then e, then the o of 'ou', else the last vowel. */
export function toneMark(syll: string, tone: string): string {
  const t = Number(tone);
  if (!(t >= 1 && t <= 5)) return syll;
  let target = -1;
  const idxA = syll.indexOf("a");
  const idxE = syll.indexOf("e");
  const idxOu = syll.indexOf("ou");
  if (idxA >= 0) target = idxA;
  else if (idxE >= 0) target = idxE;
  else if (idxOu >= 0) target = idxOu;
  else {
    for (let i = syll.length - 1; i >= 0; i--) {
      if ("aeiouv".includes(syll[i])) { target = i; break; }
    }
  }
  if (target < 0) return syll;
  const ch = syll[target];
  const marks = TONE_MARKS[ch];
  if (!marks) return syll;
  return syll.slice(0, target) + marks[t] + syll.slice(target + 1);
}

/** Tone-marked pinyin for the word spoken with `pair` (e.g. ['ma','yi'], '3-2'
 *  -> 'mǎ yí'). Returns null if the word has no compare data. */
export function guessPinyin(word: string, pair: string): string | null {
  const entry = COMPARE[word];
  const t = toneDigits(pair);
  if (!entry || t.length !== 2) return null;
  return `${toneMark(entry.py[0], t[0])} ${toneMark(entry.py[1], t[1])}`;
}

/** True if we have a synthesizable sample of `word` spoken with `pair`. */
export function hasCompareClip(word: string, pair: string): boolean {
  const entry = COMPARE[word];
  const t = toneDigits(pair);
  if (!entry || t.length !== 2) return false;
  const canonical = `${t[0]}-${t[1]}`;
  return !entry.gaps.includes(canonical);
}

/** Relative URL of the compare clip for `word` spoken with `pair`, in `voice`.
 *  Returns null when there is no such clip. */
export function compareClip(word: string, pair: string, voice: string): string | null {
  const entry = COMPARE[word];
  const t = toneDigits(pair);
  if (!entry || t.length !== 2 || !hasCompareClip(word, pair)) return null;
  const key = `${entry.py[0]}${t[0]}-${entry.py[1]}${t[1]}`;
  return `questions/${SPEED_TAG}/${voice}/_cmp/${encodeURIComponent(key)}.mp3`;
}

/** Deterministically select `count` (word, answer) pairs for a seed. */
export function pickItems(count: number, seed: number): [string, string][] {
  const items: [string, string][] = NAMES.map((p) => [p[0], p[1]]);
  new Rng(seed).shuffle(items);
  return items.slice(0, count);
}

export function buildQuestions(count: number, seed: number): Question[] {
  return pickItems(count, seed).map(([word, answer]) => ({
    word,
    answer,
    userAnswer: null,
    correct: null,
    options: [],
  }));
}

/** Attach up to 4 tone-pair options to each question. At least one option
 *  matches; sometimes two. The rest are distinct non-matching pairs. */
export function buildLuciaOptions(questions: Question[], seed: number): void {
  questions.forEach((q, idx) => {
    const rng = new Rng(`${seed}-${idx}-lucia`);
    const answer = q.answer;
    const pool = LUCIA_WORDS[answer];
    if (!pool) {
      q.options = [];
      return;
    }

    const nCorrect =
      pool.length >= 2 && rng.random() < LUCIA_DOUBLE_CHANCE ? 2 : 1;
    const correctWords = rng.sample(pool, nCorrect);
    const distractPairs = rng.sample(
      ALL_PAIRS.filter((p) => p !== answer),
      LUCIA_OPTIONS - nCorrect
    );

    const opts: Option[] = correctWords.map((w) => ({ pair: answer, word: w }));
    for (const p of distractPairs) {
      opts.push({ pair: p, word: rng.choice(LUCIA_WORDS[p]) });
    }
    rng.shuffle(opts);
    q.options = opts;
  });
}
