/**
 * Splitting for `fitTokens`: atoms, the character floor and overlap.
 *
 * Everything here works on spans of the chunk's own text, so a part is always a
 * slice of the source: whatever whitespace stood between two kept pieces stays.
 *
 * The original ladder was paragraph -> sentence -> whitespace. For text with
 * no whitespace — CJK prose, long URLs, base64, minified code — a whitespace
 * split returns the whole run as one piece, so `oversize: "split"` silently
 * emitted it OVER BUDGET. This module is the floor that cannot fail: a
 * character-level split, sized by bisection against the caller's own counter,
 * that always makes progress. Mirrors py-chunks' `_fit_split` exactly.
 */
import type { FitSplit, TokenCounter } from "./fit.js";
/**
 * A span of the chunk that is not cut further while it fits. `pre` / `suf` are
 * what a part must add when it starts / ends here: a table's header rows, or a
 * code block's fence lines.
 */
export interface Atom {
    start: number;
    end: number;
    pre: string;
    suf: string;
}
/** The part made of consecutive atoms. */
export declare function render(text: string, run: readonly Atom[]): string;
/** The pieces of `text[start:end]` between the separators of `how`. */
export declare function textAtoms(text: string, start: number, end: number, how: FitSplit, pre?: string, suf?: string): Atom[];
/**
 * `text` as atoms: table rows and code lines inside their blocks, pieces of
 * prose (per `how`) everywhere else.
 */
export declare function atoms(text: string, how: FitSplit, counter: TokenCounter, budget: number): Atom[];
/**
 * Split `text` into pieces of at most `budget` tokens, by characters.
 *
 * Bisects for the longest prefix that fits, so the number of counter calls is
 * O(parts x log len) rather than O(len). Cuts are at code points; a grapheme
 * cluster can split — the price any character-level floor pays for an
 * unconditional guarantee.
 *
 * Always advances at least one character, so a pathological counter that prices
 * a single character above the whole budget yields one-character pieces rather
 * than a hang.
 */
export declare function charSplit(text: string, counter: TokenCounter, budget: number): string[];
/**
 * Render the parts, each (after the first) reaching back into the one before.
 *
 * A part is a slice of the source, so the tail keeps the separator that stood
 * there. The tail starts at a word (any character in text with no spaces) or,
 * inside a table or code block, at a line. It carries at least `overlap` tokens
 * where the previous part has them, less if `budget` demands.
 */
export declare function withOverlap(text: string, runs: readonly Atom[][], counter: TokenCounter, budget: number, overlap: number): string[];
//# sourceMappingURL=fitSplit.d.ts.map