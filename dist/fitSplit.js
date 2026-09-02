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
export function charSplit(text, counter, budget) {
    const parts = [];
    let rest = text;
    while (rest.length > 0) {
        if (counter(rest) <= budget) {
            parts.push(rest);
            break;
        }
        // Gallop for an upper bound first: probing `rest.slice(0, mid)` costs a
        // tokenisation of `mid` units, so starting the bisection at `rest.length`
        // makes the first probes tokenise the whole remainder. Doubling out from
        // `budget` keeps every probe within ~2x the cut.
        let hi = Math.min(Math.max(budget, 16), rest.length - 1);
        while (hi < rest.length - 1 && counter(rest.slice(0, hi)) <= budget) {
            hi = Math.min(hi * 2, rest.length - 1);
        }
        let lo = 1;
        let best = 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (counter(rest.slice(0, mid)) <= budget) {
                best = mid;
                lo = mid + 1;
            }
            else {
                hi = mid - 1;
            }
        }
        parts.push(rest.slice(0, best));
        rest = rest.slice(best);
    }
    return parts;
}
/**
 * The shortest suffix of `text` carrying at least `want` tokens (bounded by
 * the whole text). Bisected on the suffix length.
 */
export function tailTokens(text, counter, want) {
    if (want <= 0 || text.length === 0)
        return "";
    if (counter(text) <= want)
        return text;
    let lo = 1;
    let hi = text.length;
    let best = text.length;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (counter(text.slice(text.length - mid)) >= want) {
            best = mid;
            hi = mid - 1;
        }
        else {
            lo = mid + 1;
        }
    }
    return text.slice(text.length - best);
}
/**
 * Prepend each part (after the first) with the previous part's tail.
 *
 * Overlap must never break the budget guarantee — tokenisation is not
 * additive across a join, so this is enforced by construction plus
 * verification: the tail is trimmed until the combined part fits `budget`.
 */
export function withOverlap(parts, counter, budget, overlap) {
    if (overlap <= 0 || parts.length < 2)
        return parts;
    const out = [];
    let prev;
    for (const part of parts) {
        if (prev === undefined) {
            out.push(part);
        }
        else {
            let tail = tailTokens(prev, counter, overlap);
            let combined = tail + part;
            while (tail.length > 0 && counter(combined) > budget) {
                tail = tail.slice(1);
                combined = tail + part;
            }
            out.push(combined);
        }
        prev = part;
    }
    return out;
}
//# sourceMappingURL=fitSplit.js.map