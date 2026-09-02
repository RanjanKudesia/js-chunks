/**
 * The 0.6.4 token features — budget floor, overlap, chunkText.
 *
 * Mirrors py_chunks/tests/test_token_features.py. The guarantee under test:
 * `oversize: "split"` may NEVER emit a part over budget, even for
 * whitespace-free text where the old floor (`text.split(/\s+/)`) returned the
 * whole run as one "piece". 23 of the 27 Python twins fail on the 0.6.3 code;
 * the charSplit floor is what makes them pass.
 */

import { describe, expect, it } from "vitest";
import { charSplit, tailTokens, withOverlap } from "../src/fitSplit.ts";
import { ChunkError, chunkText, fitTokens, type Chunk } from "../src/index.ts";

/** Char-pair counter: deterministic, whitespace-blind — every 2 chars = 1 token. */
const pairs = (text: string): number => Math.ceil(text.length / 2);

const words = (text: string): number => text.split(/\s+/).filter((w) => w !== "").length;

function chunk(content: string): Chunk {
  return { content, contentType: "paragraph", metadata: {} };
}

const CJK = "データ構造と分割の話を続ける。".repeat(30); // no whitespace at all
const URL = `https://example.com/${"segment/".repeat(80)}?q=1`;
const BASE64 = "QUJDREVGRw==".repeat(60);

describe("budget floor on whitespace-free text", () => {
  for (const [name, text] of [
    ["cjk", CJK],
    ["url", URL],
    ["base64", BASE64],
  ] as const) {
    for (const budget of [32, 64, 128]) {
      it(`${name} holds budget ${budget} and reassembles losslessly`, () => {
        const out = fitTokens([chunk(text)], pairs, budget);
        expect(out.length).toBeGreaterThan(1);
        for (const c of out) expect(pairs(c.content)).toBeLessThanOrEqual(budget);
        expect(out.map((c) => c.content).join("")).toBe(text);
      });
    }
  }

  it("english prose still splits on words, not characters", () => {
    const prose = "the quick brown fox jumps over the lazy dog. ".repeat(40).trim();
    const out = fitTokens([chunk(prose)], words, 16);
    for (const c of out) {
      expect(words(c.content)).toBeLessThanOrEqual(16);
      // word-splitting means no part starts or ends mid-word
      expect(c.content).not.toMatch(/^\S*[a-z]-$/);
    }
  });

  it("charSplit always advances even when one char exceeds the budget", () => {
    const cruel = (s: string): number => s.length * 10;
    const parts = charSplit("abc", cruel, 5);
    expect(parts).toEqual(["a", "b", "c"]);
  });
});

describe("overlap", () => {
  const text = "コンテキストの境界をまたぐ回答を守るための重複領域。".repeat(20);

  for (const overlap of [8, 16, 0.25] as const) {
    it(`overlap ${overlap} keeps every part <= budget`, () => {
      const out = fitTokens([chunk(text)], pairs, 64, { overlap });
      expect(out.length).toBeGreaterThan(1);
      for (const c of out) expect(pairs(c.content)).toBeLessThanOrEqual(64);
    });
  }

  it("consecutive parts share a real suffix/prefix", () => {
    const out = fitTokens([chunk(text)], pairs, 64, { overlap: 8 });
    for (let i = 1; i < out.length; i++) {
      const prev = out[i - 1].content;
      const cur = out[i].content;
      let shared = 0;
      for (let n = 1; n <= Math.min(prev.length, cur.length); n++) {
        if (cur.startsWith(prev.slice(prev.length - n))) shared = n;
      }
      expect(shared).toBeGreaterThanOrEqual(8);
    }
  });

  it("overlap 0 is a no-op", () => {
    const a = fitTokens([chunk(text)], pairs, 64);
    const b = fitTokens([chunk(text)], pairs, 64, { overlap: 0 });
    expect(b).toEqual(a);
  });

  for (const bad of [-1, 1.0 + 1e-9, 64, 200]) {
    it(`overlap ${bad} is rejected`, () => {
      expect(() => fitTokens([chunk(text)], pairs, 64, { overlap: bad })).toThrowError(
        ChunkError,
      );
    });
  }
});

describe("tailTokens / withOverlap primitives", () => {
  it("tailTokens returns the shortest sufficient suffix", () => {
    const tail = tailTokens("abcdefghij", pairs, 2);
    expect(pairs(tail)).toBeGreaterThanOrEqual(2);
    expect(pairs(tail.slice(1))).toBeLessThan(2);
  });

  it("withOverlap trims the tail rather than exceed the budget", () => {
    const parts = ["aaaaaaaa", "bbbbbbbb"]; // 4 tokens each under `pairs`
    const out = withOverlap(parts, pairs, 4, 2);
    for (const p of out) expect(pairs(p)).toBeLessThanOrEqual(4);
    expect(out[1].endsWith("bbbbbbbb")).toBe(true);
  });
});

describe("chunkText", () => {
  it("equals the bytes path through getChunks", async () => {
    const text = "First paragraph.\n\nSecond paragraph with more words in it.";
    const viaText = await chunkText(text);
    const { getChunks } = await import("../src/index.ts");
    const viaBytes = await getChunks(new TextEncoder().encode(text), {
      filename: "text.txt",
    });
    expect(viaText).toEqual(viaBytes);
  });

  it("rejects non-strings", async () => {
    await expect(
      // @ts-expect-error deliberate misuse
      chunkText(new Uint8Array([1, 2, 3])),
    ).rejects.toThrowError(ChunkError);
  });

  it("composes with fitTokens", async () => {
    const out = fitTokens(await chunkText("word ".repeat(400).trim()), words, 32);
    for (const c of out) expect(words(c.content)).toBeLessThanOrEqual(32);
  });
});
