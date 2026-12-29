// Spreadsheet numbers as the sheet shows them, merged cells and comments arrive
// through the binding. The engine's own tests cover the formats.
import { expect, it } from "vitest";
import { chunkDocument, getChunks, getJson, getMarkdown } from "../src/index.ts";

/** A zip with stored (uncompressed) entries: enough for an .xlsx. */
function zip(parts: Record<string, string>): Uint8Array {
  const crc32 = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    // version, flags, method, time, date, crc, sizes, name length, extra length
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, name, data]);
    const entry = Buffer.alloc(46);
    entry.write("PK\x01\x02");
    entry.writeUInt16LE(20, 4);
    common.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    files.push(local);
    directory.push(entry, name);
    offset += local.length;
  }
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...files, ...directory, end]));
}

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (type: string, target: string) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="${DOC_REL}/${type}" Target="${target}"/></Relationships>`;
const text = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const num = (ref: string, style: number, value: number) => `<c r="${ref}" s="${style}"><v>${value}</v></c>`;

const WORKBOOK = zip({
  "[Content_Types].xml":
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
  "_rels/.rels": rels("officeDocument", "xl/workbook.xml"),
  "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${DOC_REL}"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels":
    rels("worksheet", "worksheets/sheet1.xml").replace(
      "</Relationships>",
      `<Relationship Id="rId2" Type="${DOC_REL}/styles" Target="styles.xml"/></Relationships>`,
    ),
  "xl/styles.xml":
    `<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/>` +
    `<numFmt numFmtId="165" formatCode="00000"/></numFmts><cellXfs count="4"><xf numFmtId="0"/>` +
    `<xf numFmtId="9"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml":
    `<worksheet xmlns="${MAIN}"><sheetData>` +
    `<row r="1">${text("A1", "Region")}${text("B1", "Share")}${text("C1", "Price")}${text("D1", "Zip")}</row>` +
    `<row r="2">${text("A2", "North")}${num("B2", 1, 0.25)}${num("C2", 2, 1148)}${num("D2", 3, 501)}</row>` +
    `<row r="3">${num("B3", 1, 0.75)}${num("C3", 2, 2)}${num("D3", 3, 502)}</row>` +
    `</sheetData><mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells></worksheet>`,
  "xl/worksheets/_rels/sheet1.xml.rels": rels("comments", "../comments1.xml"),
  "xl/comments1.xml":
    `<comments xmlns="${MAIN}"><authors><author>Ann</author></authors><commentList>` +
    `<comment ref="B2" authorId="0"><text><t>check this</t></text></comment></commentList></comments>`,
});

it("formatted numbers, merged cells and comments arrive", async () => {
  const options = { filename: "s.xlsx" };
  const doc = await getJson(WORKBOOK, options);

  const table = doc.blocks.find((b) => b.type === "table")!;
  if (table.type !== "table") throw new Error("no table");
  const row = table.rows[1].cells.slice(1);
  expect(row.map((c) => [c.type, c.text, c.value])).toEqual([
    ["number", "25%", "0.25"],
    ["number", "$1,148.00", "1148"],
    ["number", "00501", "501"],
  ]);
  expect(table.rows[2].cells[0].text).toBe(""); // the grid stays as in the file

  expect(doc.annotations!.sheets![0].merged_cells).toEqual(["A2:A3"]);
  const [note] = doc.annotations!.comments!;
  expect(note).toMatchObject({ author: "Ann", text: "check this", sheet: "Sales", cell: "B2" });
  expect(table.comments).toEqual([note.id]);

  const chunks = await getChunks(WORKBOOK, options);
  const all = chunks.map((c) => c.content).join("\n");
  for (const shown of ["25%", "$1,148.00", "00501"]) expect(all).toContain(shown);
  expect(all.split("North")).toHaveLength(3); // the merge repeats down its rows
  expect(all).not.toContain("check this");
  expect(await getMarkdown(WORKBOOK, options)).toContain("> **Comment by Ann (B2):** check this");
  expect(await chunkDocument(doc)).toEqual(chunks);
});
