/**
 * js-chunks — idiomatic TypeScript wrapper around the WASM-backed
 * `rs-chunks` document chunking engine.
 *
 * Output matches the py-chunks / rs-chunks reference engine.
 *
 * The WASM artifact is produced separately (not by this package's build) via:
 *   wasm-pack build --target nodejs   -> pkg-node   (Node, default here)
 *   wasm-pack build --target web      -> pkg-web    (browser / Deno / bundlers via the "js-chunks/web" subpath)
 *
 * PDF is parsed by the engine itself, in wasm, exactly as py-chunks and
 * rs-chunks parse it — there is no host-side PDF parser and no optional peer
 * dependency any more. The one thing wasm cannot do is *render* a page, so a
 * scanned PDF with no extractable text reports that rather than returning page
 * rasters (see the PDF notes in the README).
 */

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface Chunk {
  content: string;
  contentType: string;
  metadata: Record<string, unknown>;
}

// The error contract lives in `errors.ts` so pure host-side helpers (fitTokens)
// can throw the same `ChunkError` without importing this wasm-backed module.
// Re-exported here because this is the public entry point.
export { ChunkError, type ChunkErrorKind } from "./errors.js";
import { ChunkError, wrapWasm } from "./errors.js";

export type * from "./document.js";
import type { StructuredDocument } from "./document.js";

// The token-budget helper: pure TypeScript, no wasm, deliberately parity-exempt.
export { fitTokens } from "./fit.js";
export type {
  FitMerge,
  FitMergeMetadata,
  FitOptions,
  FitOversize,
  FitSplit,
  TokenCounter,
} from "./fit.js";

/** An extracted embedded image: its markdown reference name and raw bytes. */
export interface ChunkImage {
  name: string;
  data: Uint8Array;
}

export interface ChunksWithImages {
  chunks: Chunk[];
  images: ChunkImage[];
}

export interface MarkdownWithImages {
  markdown: string;
  images: ChunkImage[];
}

export type ChunkMode =
  | "default"
  | "section"
  | "semantic"
  | "sentence"
  | "page_aware"
  | "sliding_window"
  | "row"
  | "table"
  | "sheet"
  | "structural";

export interface ChunkOptions {
  mode?: ChunkMode;
  windowSize?: number;
  overlap?: number;
  sentencesPerChunk?: number;
  paragraphsPerPage?: number;
  /** Required when `source` is raw bytes and carries no name of its own. */
  filename?: string;
  /** Return extracted embedded images alongside the result (py-chunks `list_images=True`). */
  listImages?: boolean;
}

/** A byte-like source that can be normalized to `Uint8Array`. */
export type ByteSource = Uint8Array | ArrayBuffer | Blob;

/**
 * A chunking source. May be:
 *  - a filesystem path (Node only) — filename is derived from it
 *  - a `Uint8Array`, `ArrayBuffer`, Node `Buffer`, or `Blob` — needs a filename
 */
export type ChunkSource = string | ByteSource;

const DEFAULTS: Required<Omit<ChunkOptions, "filename" | "listImages">> = {
  mode: "default",
  windowSize: 3,
  overlap: 1,
  sentencesPerChunk: 3,
  paragraphsPerPage: 15,
};

// ---------------------------------------------------------------------------
// WASM module loading (runtime-aware)
// ---------------------------------------------------------------------------

interface RawImage {
  name: string;
  data: Uint8Array;
}

interface RawChunksWithImages {
  chunks: RawChunk[];
  images: RawImage[];
}

interface RawMarkdownWithImages {
  markdown: string;
  images: RawImage[];
}

interface WasmModule {
  getChunks: (
    data: Uint8Array,
    filename: string,
    mode: string,
    windowSize: number,
    overlap: number,
    sentencesPerChunk: number,
    paragraphsPerPage: number,
  ) => RawChunk[];
  getMarkdown: (data: Uint8Array, filename: string) => string;
  getJson: (data: Uint8Array, filename: string) => string;
  chunkDocument: (
    json: string,
    mode: string,
    windowSize: number,
    overlap: number,
    sentencesPerChunk: number,
    paragraphsPerPage: number,
  ) => RawChunk[];
  renderMarkdown: (json: string) => string;
  getChunksWithImages: (
    data: Uint8Array,
    filename: string,
    mode: string,
    windowSize: number,
    overlap: number,
    sentencesPerChunk: number,
    paragraphsPerPage: number,
  ) => RawChunksWithImages;
  getMarkdownWithImages: (data: Uint8Array, filename: string) => RawMarkdownWithImages;
  chunkPdfMarkdown: (
    markdown: string,
    totalPages: number,
    mode: string,
    windowSize: number,
    overlap: number,
    sentencesPerChunk: number,
    paragraphsPerPage: number,
  ) => RawChunk[];
  chunkPdfMarkdownWithImages: (
    markdown: string,
    images: RawImage[],
    totalPages: number,
    mode: string,
    windowSize: number,
    overlap: number,
    sentencesPerChunk: number,
    paragraphsPerPage: number,
  ) => RawChunksWithImages;
  normalizePdfMarkdown: (markdown: string) => string;
}

interface RawChunk {
  content: string;
  content_type: string;
  metadata: Record<string, unknown>;
}

let _wasm: WasmModule | undefined;
let _wasmPromise: Promise<WasmModule> | undefined;

const isNode =
  typeof process !== "undefined" &&
  process.versions != null &&
  process.versions.node != null &&
  // Deno also defines `process` in recent versions; exclude it.
  typeof (globalThis as { Deno?: unknown }).Deno === "undefined";

/**
 * Load the wasm engine. On Node the synchronous CommonJS `pkg-node` build is
 * used (fast, no async init). On browsers / Deno / bundlers, the `pkg-web`
 * build is instantiated asynchronously. Cached after first load.
 */
async function loadWasm(): Promise<WasmModule> {
  if (_wasm) return _wasm;
  if (_wasmPromise) return _wasmPromise;

  _wasmPromise = (async () => {
    if (isNode) {
      // pkg-node ships CJS that instantiates the wasm synchronously on require.
      const { createRequire } = await import("node:module");
      const require = createRequire(import.meta.url);
      _wasm = require("../pkg-node/chunks_wasm.js") as WasmModule;
      return _wasm;
    }
    // Browser / Deno (unbundled): the web build exposes a default `init()` that
    // instantiates the wasm, plus the named exports.
    //
    // KNOWN LIMITATION — bundlers: `@vite-ignore` deliberately hides this
    // dynamic import from bundlers (vite/webpack/rollup), so a *bundled*
    // browser app neither bundles the glue nor copies chunks_wasm_bg.wasm,
    // and this path 404s at runtime. Bundled apps must import the web build
    // explicitly via the `js-chunks/web` subpath export and serve the .wasm
    // asset — see "Bundlers (vite/webpack)" in the README. This auto-loader
    // works as-is only where the specifier resolves at runtime (Node, Deno,
    // unbundled browser ESM).
    const mod = (await import(
      /* @vite-ignore */ "../pkg-web/chunks_wasm.js"
    )) as unknown as WasmModule & { default: (arg?: unknown) => Promise<unknown> };
    if (typeof mod.default === "function") {
      await mod.default();
    }
    _wasm = mod;
    return mod;
  })();

  return _wasmPromise;
}

// ---------------------------------------------------------------------------
// Source normalization
// ---------------------------------------------------------------------------

interface Normalized {
  data: Uint8Array;
  filename: string;
}

function basename(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function isArrayBuffer(v: unknown): v is ArrayBuffer {
  return (
    typeof ArrayBuffer !== "undefined" &&
    (v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]")
  );
}

function isBlob(v: unknown): v is Blob {
  return typeof Blob !== "undefined" && v instanceof Blob;
}

async function normalizeSource(
  source: ChunkSource,
  opts: ChunkOptions,
): Promise<Normalized> {
  // Filesystem path (Node only).
  if (typeof source === "string") {
    if (!isNode) {
      throw new ChunkError(
        "Filesystem paths are only supported on Node. Pass a Uint8Array/ArrayBuffer/Blob with opts.filename instead.",
        "invalid-arg",
      );
    }
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    const fs = require("node:fs") as typeof import("node:fs");
    // A missing or unreadable path used to escape as Node's own Error, so
    // `catch (e) { if (e instanceof ChunkError) }` silently missed the single
    // most common failure. `io` is the kind the engine uses for the same
    // condition when it reads the file itself.
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(source);
    } catch (e) {
      throw new ChunkError(
        e instanceof Error ? e.message : String(e),
        "io",
      );
    }
    const data = new Uint8Array(bytes);
    const filename = opts.filename ?? basename(source);
    return { data, filename };
  }

  // Blob (may carry a name).
  if (isBlob(source)) {
    return normalizeBlob(source, opts);
  }

  // ArrayBuffer.
  if (isArrayBuffer(source)) {
    const data = new Uint8Array(source);
    return { data, filename: requireFilename(opts.filename) };
  }

  // Uint8Array / Node Buffer (Buffer is a Uint8Array subclass).
  if (source instanceof Uint8Array) {
    return { data: source, filename: requireFilename(opts.filename) };
  }

  throw new ChunkError(
    "Unsupported source: expected a string path, Uint8Array, ArrayBuffer, Buffer, or Blob.",
    "invalid-arg",
  );
}

/**
 * Read a Blob's bytes and its optional `name`.
 *
 * Both reads are caller-controlled code: `Blob` is subclassable, so
 * `arrayBuffer()` can reject and a `name` getter can throw. Either used to
 * escape as whatever it threw, breaking `catch (e) { if (e instanceof
 * ChunkError) }`. Failing to read the source's bytes is the same condition the
 * path branch above reports, so it reports the same kind (`io`); the
 * missing-filename check stays outside, where it keeps its own `invalid-arg`.
 */
async function normalizeBlob(source: Blob, opts: ChunkOptions): Promise<Normalized> {
  let data: Uint8Array;
  let blobName: string | undefined;
  try {
    data = new Uint8Array(await source.arrayBuffer());
    const named = (source as Blob & { name?: unknown }).name;
    blobName = typeof named === "string" ? named : undefined;
  } catch (e) {
    throw new ChunkError(e instanceof Error ? e.message : String(e), "io");
  }
  return { data, filename: requireFilename(opts.filename ?? blobName) };
}

function requireFilename(name: string | undefined): string {
  if (!name) {
    throw new ChunkError(
      "A filename is required for byte sources (pass opts.filename or a named Blob) so the engine can route by extension.",
      "invalid-arg",
    );
  }
  return name;
}

function mapChunk(raw: RawChunk): Chunk {
  return {
    content: raw.content,
    contentType: raw.content_type,
    // metadata is already a plain object — pass through untouched.
    metadata: raw.metadata ?? {},
  };
}

function mapImage(raw: RawImage): ChunkImage {
  return { name: raw.name, data: raw.data };
}

function resolveOpts(
  opts: ChunkOptions,
): Required<Omit<ChunkOptions, "filename" | "listImages">> {
  return {
    mode: opts.mode ?? DEFAULTS.mode,
    windowSize: opts.windowSize ?? DEFAULTS.windowSize,
    overlap: opts.overlap ?? DEFAULTS.overlap,
    sentencesPerChunk: opts.sentencesPerChunk ?? DEFAULTS.sentencesPerChunk,
    paragraphsPerPage: opts.paragraphsPerPage ?? DEFAULTS.paragraphsPerPage,
  };
}

// ---------------------------------------------------------------------------
// Option snapshotting + validation
// ---------------------------------------------------------------------------

/** Every key an options object is ever read for. */
const OPT_KEYS = [
  "mode",
  "windowSize",
  "overlap",
  "sentencesPerChunk",
  "paragraphsPerPage",
  "filename",
  "listImages",
] as const;

/**
 * Copy `opts` into a plain object, once, before anything else reads a key.
 *
 * Three escapes from the {@link ChunkError} contract came through this argument
 * and are closed here:
 *  - `getChunks(bytes, null)` threw a raw `TypeError` — the source normaliser
 *    dereferenced `opts.filename` without a guard.
 *  - a throwing *getter* on `opts` propagated as whatever it threw.
 *  - `streamChunks(bytes, opts)` invoked such a getter via `{ ...opts }`, so
 *    even a caller who never read the key paid for it.
 *
 * Every later read goes through the returned plain object, so a getter runs at
 * most once and can never fire mid-parse.
 */
function snapshotOpts(opts: unknown): ChunkOptions {
  // `undefined` is the documented default; `null` is the same intent, spelled
  // the way a JS (untyped) caller spells it.
  if (opts === undefined || opts === null) return {};
  if (typeof opts !== "object" && typeof opts !== "function") {
    throw new ChunkError(
      `opts must be an object, got ${typeof opts}.`,
      "invalid-arg",
    );
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of OPT_KEYS) {
    let value: unknown;
    try {
      value = (opts as Record<string, unknown>)[key];
    } catch (e) {
      throw new ChunkError(
        `opts.${key} could not be read: ${e instanceof Error ? e.message : String(e)}`,
        "invalid-arg",
      );
    }
    if (value !== undefined) snapshot[key] = value;
  }
  return snapshot as ChunkOptions;
}

/**
 * The numeric options: the mode that reads each one, the engine's own name and
 * sentence for a bad value, and the harmless value an ignored one becomes (0
 * for `sentencesPerChunk`: CSV, TSV and spreadsheets read it in every mode, as
 * their rows in a chunk, and the engine refuses 0 for them). Same rules as
 * py-chunks.
 */
const NUMERIC_OPTS = [
  ["sentencesPerChunk", "sentence", "sentences_per_chunk", 0],
  ["windowSize", "sliding_window", "window_size", 1],
  ["overlap", "sliding_window", "overlap", 0],
  ["paragraphsPerPage", "page_aware", "paragraphs_per_page", 1],
] as const;

/** Larger than any document, and it fits the engine's 32-bit integer. */
const HUGE = 2 ** 31 - 1;

/**
 * Check the options once, before the wasm boundary. It takes `usize`, so a
 * negative, fractional or huge value would be coerced, not rejected:
 * `windowSize: -1` used to return chunks and `2.5` truncated to 2. A mode
 * ignores the arguments it does not read, whatever their value. A wrong type
 * is always refused, and names the camelCase key the caller typed.
 */
function validateOpts(opts: ChunkOptions): void {
  for (const key of ["filename", "mode"] as const) {
    const value = opts[key];
    if (value !== undefined && typeof value !== "string") {
      throw new ChunkError(
        `${key} must be a string, got ${typeof value}.`,
        "invalid-arg",
      );
    }
  }
  const bad = (message: string) => new ChunkError(message, "invalid-arg");
  for (const [key, reader, name, unread] of NUMERIC_OPTS) {
    const value: unknown = opts[key];
    if (value === undefined) continue;
    if (typeof value !== "number") throw bad(`${key} must be a number, got ${typeof value}.`);
    const usable = Number.isInteger(value) && value >= 0 && value <= HUGE;
    if ((opts.mode ?? DEFAULTS.mode) !== reader) {
      // `sentencesPerChunk` keeps a usable value: tables read it.
      if (key === "windowSize" || key === "overlap") {
        // Both or neither: CSV refuses an overlap that is not below the window.
        opts.windowSize = 1;
        opts.overlap = 0;
      } else if (key !== "sentencesPerChunk" || !usable) {
        opts[key] = unread;
      }
      continue;
    }
    if (!Number.isInteger(value)) throw bad(`${name} must be an integer, got ${value}`);
    if (key === "overlap") {
      if (value < 0) throw bad("overlap must be 0 or more");
      if (value >= (opts.windowSize ?? DEFAULTS.windowSize)) {
        throw bad("overlap must be less than window_size");
      }
    } else if (value <= 0) {
      throw bad(`${name} must be greater than 0`);
    }
    opts[key] = Math.min(value, HUGE);
  }
}

/** Snapshot + validate in one step — every public entry point starts here. */
function prepareOpts(opts: unknown): ChunkOptions {
  const snapshot = snapshotOpts(opts);
  validateOpts(snapshot);
  return snapshot;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Chunk a document. `source` may be a filesystem path (Node), `Uint8Array`,
 * `ArrayBuffer`, Node `Buffer`, or `Blob`. When bytes are passed, provide a
 * filename via `opts.filename` (or a named `Blob`) for extension routing.
 *
 * With `listImages: true`, resolves to `{ chunks, images }`.
 */
export async function getChunks(
  source: ChunkSource,
  opts?: ChunkOptions & { listImages?: false },
): Promise<Chunk[]>;
export async function getChunks(
  source: ChunkSource,
  opts: ChunkOptions & { listImages: true },
): Promise<ChunksWithImages>;
export async function getChunks(
  source: ChunkSource,
  opts: ChunkOptions = {},
): Promise<Chunk[] | ChunksWithImages> {
  const safe = prepareOpts(opts);
  const { data, filename } = await normalizeSource(source, safe);
  const o = resolveOpts(safe);
  const wasm = await loadWasm();

  if (safe.listImages) {
    const raw = wrapWasm(() =>
      wasm.getChunksWithImages(
        data,
        filename,
        o.mode,
        o.windowSize,
        o.overlap,
        o.sentencesPerChunk,
        o.paragraphsPerPage,
      ),
    );
    return { chunks: (raw.chunks ?? []).map(mapChunk), images: (raw.images ?? []).map(mapImage) };
  }

  const raw = wrapWasm(() =>
    wasm.getChunks(
      data,
      filename,
      o.mode,
      o.windowSize,
      o.overlap,
      o.sentencesPerChunk,
      o.paragraphsPerPage,
    ),
  );
  return (raw ?? []).map(mapChunk);
}

/**
 * Chunk a bare string — no file, no extension. The text is routed through the
 * plain-text pipeline, so it returns the same structure-aware chunks a `.txt`
 * file would, and composes with {@link fitTokens}. Mirrors py-chunks'
 * `chunk_text`.
 *
 * Strings are content here, never paths: pass a path to {@link getChunks}
 * instead.
 */
export async function chunkText(
  text: string,
  opts: Omit<ChunkOptions, "filename" | "listImages"> = {},
): Promise<Chunk[]> {
  if (typeof text !== "string") {
    throw new ChunkError(
      `chunkText expects a string, got ${typeof text}. For bytes or files, use getChunks.`,
      "invalid-arg",
    );
  }
  const data = new TextEncoder().encode(text);
  return getChunks(data, { ...opts, filename: "text.txt" });
}

/**
 * Convert a document to Markdown. Same source rules as {@link getChunks}.
 * With `listImages: true`, resolves to `{ markdown, images }`.
 */
export async function getMarkdown(
  source: ChunkSource,
  opts?: ChunkOptions & { listImages?: false },
): Promise<string>;
export async function getMarkdown(
  source: ChunkSource,
  opts: ChunkOptions & { listImages: true },
): Promise<MarkdownWithImages>;
export async function getMarkdown(
  source: ChunkSource,
  opts: ChunkOptions = {},
): Promise<string | MarkdownWithImages> {
  const safe = prepareOpts(opts);
  const { data, filename } = await normalizeSource(source, safe);
  const wasm = await loadWasm();

  if (safe.listImages) {
    const raw = wrapWasm(() => wasm.getMarkdownWithImages(data, filename));
    return { markdown: raw.markdown, images: (raw.images ?? []).map(mapImage) };
  }
  return wrapWasm(() => wasm.getMarkdown(data, filename));
}

/**
 * The structured document (`chunk-engine/document@1`): typed blocks, real
 * table cells with row/column spans, formatting spans, list markers,
 * comments, notes, headers/footers and document properties. Built from the
 * format's own parse, never from its markdown, and byte-identical to
 * py-chunks `get_json`. Same source rules as {@link getChunks}.
 *
 * Supported today: .docx .docm .dotx .dotm .pdf .pptx .potx .potm .ppsx .ppsm
 * .xlsx .xls .xlsm .xlsb .ods .xltx .xltm .csv .tsv .html .htm .epub .md .txt
 * .eml .mbox .msg .odt .odp .rtf .ipynb .json .jsonl .ndjson .doc .ppt — every
 * format `getChunks` reads. Other extensions reject with
 * `kind: "unsupported"` rather than returning a markdown-shaped guess.
 */
export async function getJson(
  source: ChunkSource,
  opts: Pick<ChunkOptions, "filename"> = {},
): Promise<StructuredDocument> {
  const safe = prepareOpts(opts);
  const { data, filename } = await normalizeSource(source, safe);
  const wasm = await loadWasm();
  return JSON.parse(wrapWasm(() => wasm.getJson(data, filename))) as StructuredDocument;
}

/** A structured document as an object or as its JSON text. */
function documentJson(doc: StructuredDocument | string): string {
  if (typeof doc === "string") return doc;
  if (doc !== null && typeof doc === "object") return JSON.stringify(doc);
  throw new ChunkError(`doc must be a document object or a JSON string, got ${doc === null ? "null" : typeof doc}.`, "invalid-arg");
}

/**
 * Chunk a structured document — {@link getJson}'s output, edited or not —
 * with the modes and options of {@link getChunks}. For an unedited document
 * the chunks are identical to `getChunks` on the file it came from; after an
 * edit they follow it (a removed block's text is gone, reordered blocks are
 * chunked in their new order). Same as py-chunks `chunk_document`.
 *
 * Works for every format `getJson` reads. A value that is not a
 * `chunk-engine/document@1` document (another schema, an unknown block type,
 * malformed JSON) rejects with `kind: "parse"`.
 */
export async function chunkDocument(
  doc: StructuredDocument | string,
  opts: Omit<ChunkOptions, "filename" | "listImages"> = {},
): Promise<Chunk[]> {
  const safe = prepareOpts(opts);
  const json = documentJson(doc);
  const o = resolveOpts(safe);
  const wasm = await loadWasm();
  const raw = wrapWasm(() =>
    wasm.chunkDocument(json, o.mode, o.windowSize, o.overlap, o.sentencesPerChunk, o.paragraphsPerPage),
  );
  return (raw ?? []).map(mapChunk);
}

/**
 * Markdown for a structured document; for an unedited one, identical to
 * {@link getMarkdown} on the file it came from. Errors as {@link chunkDocument}.
 */
export async function renderMarkdown(doc: StructuredDocument | string): Promise<string> {
  const json = documentJson(doc);
  const wasm = await loadWasm();
  return wrapWasm(() => wasm.renderMarkdown(json));
}

/**
 * Yield chunks one at a time as an `AsyncGenerator`.
 *
 * **This is an ergonomic wrapper, not incremental streaming.** The wasm
 * boundary is a synchronous full-parse: this computes the complete array via
 * {@link getChunks} and *then* yields its elements. Results are identical to
 * {@link getChunks}, and so is peak memory — the whole document and the whole
 * chunk list are in memory before the first `yield`. Use it for `for await`
 * ergonomics and for interleaving downstream work with iteration, not to
 * bound memory on a large file.
 *
 * (`rs-chunks` and `py-chunks` do have truly incremental streaming for some
 * formats; wasm does not — see the README.)
 */
export async function* streamChunks(
  source: ChunkSource,
  opts: ChunkOptions = {},
): AsyncGenerator<Chunk, void, unknown> {
  // Snapshot first: spreading a raw `opts` invokes every getter on it, so a
  // throwing getter escaped here even though this function reads no key itself.
  const chunks = await getChunks(source, { ...prepareOpts(opts), listImages: false });
  for (const chunk of chunks) {
    yield chunk;
  }
}

/**
 * Chunk Markdown that some *other* PDF parser produced. `.pdf` input is parsed
 * by the engine itself — this is for callers who already have markdown of their
 * own and want it chunked the same way. `totalPages` populates
 * `document_metadata.total_pages`.
 */
export async function chunkPdfMarkdown(
  markdown: string,
  totalPages: number,
  opts: ChunkOptions = {},
): Promise<Chunk[]> {
  const o = resolveOpts(prepareOpts(opts));
  const wasm = await loadWasm();
  const raw = wrapWasm(() =>
    wasm.chunkPdfMarkdown(
      markdown,
      totalPages,
      o.mode,
      o.windowSize,
      o.overlap,
      o.sentencesPerChunk,
      o.paragraphsPerPage,
    ),
  );
  return (raw ?? []).map(mapChunk);
}

/**
 * Like {@link chunkPdfMarkdown}, but with host-supplied PDF images: `images`
 * entries are `{ name, data }` where `name` matches the `![](name)` reference
 * in the markdown. Resolves to `{ chunks, images }` with image chunks first —
 * the same shape `getChunks(..., { listImages: true })` returns.
 *
 * `.pdf` input is parsed (images included) by the engine itself — this exists
 * for callers who parsed the PDF with some other tool and want identical
 * chunking. It is also what the chunkengine.dev playground drives.
 */
export async function chunkPdfMarkdownWithImages(
  markdown: string,
  images: ChunkImage[],
  totalPages: number,
  opts: ChunkOptions = {},
): Promise<ChunksWithImages> {
  const o = resolveOpts(prepareOpts(opts));
  const wasm = await loadWasm();
  const raw = wrapWasm(() =>
    wasm.chunkPdfMarkdownWithImages(
      markdown,
      images,
      totalPages,
      o.mode,
      o.windowSize,
      o.overlap,
      o.sentencesPerChunk,
      o.paragraphsPerPage,
    ),
  );
  return { chunks: (raw.chunks ?? []).map(mapChunk), images: (raw.images ?? []).map(mapImage) };
}

/**
 * Apply the engine's PDF-markdown normalisation (author-block handling, etc.)
 * to markdown a *host-side* PDF parser produced. {@link chunkPdfMarkdown}
 * already normalises internally; use this when you need the normalised
 * markdown string itself to match what `getMarkdown` would emit.
 */
export async function normalizePdfMarkdown(markdown: string): Promise<string> {
  const wasm = await loadWasm();
  return wrapWasm(() => wasm.normalizePdfMarkdown(markdown));
}
