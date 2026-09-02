/**
 * Splitting floors for `fitTokens` — the parts below whitespace.
 *
 * The original ladder was paragraph -> sentence -> whitespace. For text with
 * no whitespace — CJK prose, long URLs, base64, minified code — a whitespace
 * split returns the whole run as one piece, so `oversize: "split"` silently
 * emitted it OVER BUDGET. This module is the floor that cannot fail: a
 * character-level split, sized by bisection against the caller's own counter,
 * that always makes progress. Mirrors py-chunks' `_fit_split` exactly.
 */
import type { TokenCounter } from "./fit.js";
/**
 * Split `text` into pieces of at most `budget` tokens, by characters.
 *
 * Bisects for the longest prefix that fits, so the number of counter calls is
 * O(parts x log len) rather than O(len). Cuts are at UTF-16 code units; a
 * surrogate pair or grapheme cluster can split — the price any
 * character-level floor pays for an unconditional guarantee.
 *
 * Always advances at least one unit, so a pathological counter that prices a
 * single character above the whole budget yields one-unit pieces rather than
 * a hang.
 */
export declare function charSplit(text: string, counter: TokenCounter, budget: number): string[];
/**
 * The shortest suffix of `text` carrying at least `want` tokens (bounded by
 * the whole text). Bisected on the suffix length.
 */
export declare function tailTokens(text: string, counter: TokenCounter, want: number): string;
/**
 * Prepend each part (after the first) with the previous part's tail.
 *
 * Overlap must never break the budget guarantee — tokenisation is not
 * additive across a join, so this is enforced by construction plus
 * verification: the tail is trimmed until the combined part fits `budget`.
 */
export declare function withOverlap(parts: string[], counter: TokenCounter, budget: number, overlap: number): string[];
//# sourceMappingURL=fitSplit.d.ts.map