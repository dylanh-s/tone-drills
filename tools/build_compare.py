#!/usr/bin/env python3
"""Build the data for compare-mode ("hear your tones").

For every drill word we want to be able to play the word's own syllables spoken
with whatever (wrong) tone pair the user guessed. edge-tts speaks hanzi, not
pinyin, so for each (syllable, tone) we pick a representative character that has
exactly that reading; stitched two-up, that character pair is a synthesis
vehicle that sounds like the drill word mispronounced with the guessed tones.
The audio is keyed by pinyin (never by the vehicle hanzi), so the web app only
needs each word's toneless base pinyin.

Outputs (committed to the repo; regenerate with `python tools/build_compare.py`):

  compare.json        read by tone_drill.py to synthesize the clips
                      { "clips": { "<key>": "<hanzi pair>" },
                        "words": { "<word>": {"py":[s1,s2], "gaps":[...]} } }
  src/compareData.ts  read by the web app to locate clips + show guessed pinyin
                      COMPARE[word] = { py:[s1,s2], gaps:[...] }

A clip key is "<s1><t1>-<s2><t2>", tone 5 = neutral, e.g. "ma3-yi2".

Requires pypinyin (a dev-only dependency; not needed at drill time or in CI).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

try:
    from pypinyin import lazy_pinyin, Style
    from pypinyin.constants import PINYIN_DICT
    from pypinyin.contrib.tone_convert import to_tone3
except ImportError:  # pragma: no cover
    sys.exit("pypinyin is required: pip install pypinyin")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from tone_drill import NAMES, LUCIA_WORDS  # single source of truth for words

# First syllable never carries neutral tone; the second may (tone 5).
FIRST_TONES = ["1", "2", "3", "4"]
SECOND_TONES = ["1", "2", "3", "4", "5"]


def norm(syll: str) -> str:
    """Normalise a pypinyin syllable to an ascii, tone-less key (ü -> v)."""
    return syll.replace("ü", "v").replace("u:", "v")


def base_pinyin(word: str) -> list[str] | None:
    """Toneless base pinyin per syllable, e.g. '蚂蚁' -> ['ma', 'yi']."""
    sylls = lazy_pinyin(word, style=Style.TONE3, errors="ignore")
    out = []
    for s in sylls:
        s = norm(s)
        # strip a trailing tone digit if present
        if s and s[-1].isdigit():
            s = s[:-1]
        if not s.isalpha():
            return None
        out.append(s)
    return out if len(out) == 2 else None


def build_reverse() -> dict[tuple[str, str], str]:
    """Map (syllable, tone) -> the most common character read that way.

    Only a character's PRIMARY (first) reading counts: a TTS engine pronounces
    an isolated character by its default reading, so indexing secondary/literary
    readings (e.g. 九's bogus 'jiu1', 拜's 'bai2') would pick a vehicle that gets
    spoken with the WRONG tone. Among valid candidates, prefer characters that
    encode in GB2312 (the ~6.7k everyday simplified set), then lowest code point.
    """
    best: dict[tuple[str, str], tuple] = {}
    for cp, readings in PINYIN_DICT.items():
        ch = chr(cp)
        try:
            common = 0 if ch.encode("gb2312") else 1
        except (UnicodeEncodeError, LookupError):
            common = 1
        # rank: prefer common (0), then lower code point
        rank = (common, cp)
        marked = readings.split(",")[0]  # primary reading only
        t3 = norm(to_tone3(marked, neutral_tone_with_five=True))
        if not t3 or not t3[-1].isdigit():
            continue
        syll, tone = t3[:-1], t3[-1]
        if not syll.isalpha():
            continue
        key = (syll, tone)
        if key not in best or rank < best[key][0]:
            best[key] = (rank, ch)
    return {k: v[1] for k, v in best.items()}


def all_words() -> list[str]:
    words = {w for w, _ in NAMES}
    for group in LUCIA_WORDS.values():
        words.update(group)
    return sorted(words)


def main() -> None:
    reverse = build_reverse()

    clips: dict[str, str] = {}
    words: dict[str, dict] = {}
    gap_cells = 0
    total_cells = 0

    for word in all_words():
        py = base_pinyin(word)
        if py is None:
            print(f"  ! skipping {word!r}: could not derive 2-syllable pinyin")
            continue
        s1, s2 = py
        gaps: list[str] = []
        for t1 in FIRST_TONES:
            for t2 in SECOND_TONES:
                total_cells += 1
                pair = f"{t1}-{t2}"
                c1 = reverse.get((s1, t1))
                c2 = reverse.get((s2, t2))
                if c1 is None or c2 is None:
                    gaps.append(pair)
                    gap_cells += 1
                    continue
                key = f"{s1}{t1}-{s2}{t2}"
                clips[key] = c1 + c2
        words[word] = {"py": [s1, s2], "gaps": gaps}

    # compare.json
    (ROOT / "compare.json").write_text(
        json.dumps({"clips": clips, "words": words}, ensure_ascii=False, indent=0) + "\n",
        encoding="utf-8",
    )

    # src/compareData.ts
    lines = [
        "// AUTO-GENERATED by tools/build_compare.py — do not edit by hand.",
        "// Per drill word: toneless base pinyin (py) and the tone pairs that have",
        "// no synthesizable sample (gaps). Used by compare-mode to play the word's",
        "// own syllables spoken with the guessed tones.",
        "",
        "export interface CompareEntry {",
        "  py: [string, string];",
        "  gaps: string[];",
        "}",
        "",
        "export const COMPARE: Record<string, CompareEntry> = {",
    ]
    for word in sorted(words):
        e = words[word]
        py = json.dumps(e["py"], ensure_ascii=False)
        gaps = json.dumps(e["gaps"], ensure_ascii=False)
        lines.append(f'  {json.dumps(word, ensure_ascii=False)}: {{ py: {py}, gaps: {gaps} }},')
    lines.append("};")
    lines.append("")
    (ROOT / "src" / "compareData.ts").write_text("\n".join(lines), encoding="utf-8")

    print(
        f"Wrote compare.json ({len(clips)} distinct clips) and src/compareData.ts "
        f"({len(words)} words). Gap cells: {gap_cells}/{total_cells}."
    )


if __name__ == "__main__":
    main()
