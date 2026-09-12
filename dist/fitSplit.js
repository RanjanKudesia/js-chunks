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
        // Gallop for an upper bound first: probing `rest.slice(0, mid)` costs a
        // tokenisation of `mid` units, so both a whole-remainder "does it fit?"
        // check and a bisection started at `rest.length` would tokenise the full
        // remainder every iteration — O(parts x len), measured at 740s vs 4s on
        // a 180k-char run before this shape. Doubling out from `budget` keeps
        // every probe within ~2x the final cut, and the gallop itself proves the
        // tail fits when it reaches the end under budget.
        let hi = Math.min(Math.max(budget, 16), rest.length);
        while (hi < rest.length && counter(rest.slice(0, hi)) <= budget) {
            hi = Math.min(hi * 2, rest.length);
        }
        if (hi === rest.length && counter(rest) <= budget) {
            parts.push(rest);
            break;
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
    // Gallop out from a suffix sized like the ask before bisecting: a
    // bisection over the whole text tokenises half of it on the first probe,
    // the same O(len)-per-call shape charSplit had to shed.
    let hi = Math.min(Math.max(want, 16), text.length);
    while (hi < text.length && counter(text.slice(text.length - hi)) < want) {
        hi = Math.min(hi * 2, text.length);
    }
    if (hi === text.length && counter(text) <= want)
        return text;
    let lo = 1;
    let best = hi;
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