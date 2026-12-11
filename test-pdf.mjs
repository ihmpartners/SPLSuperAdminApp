/**
 * test-pdf.mjs — the browser PDF extractor (pdf-extract.cjs, on pdf.js)
 * against the real Python pipeline on the same PDF: identical chapters,
 * headings, paragraphs, bullets and ids. Uses testdata/sample-manual.pdf by
 * default, or the real manual:
 *   node test-pdf.mjs [manual.pdf sections.json]
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mainFile } from "./main-repo.mjs";
const require = createRequire(import.meta.url);
const PdfExtract = require("./pdf-extract.cjs");
globalThis.DEFAULT_CORRECTIONS = JSON.parse(readFileSync(mainFile("corrections.json"), "utf8"));
const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js");

const pdfPath = process.argv[2] || new URL("./testdata/sample-manual.pdf", import.meta.url).pathname;
const specPath = process.argv[3] || new URL("./testdata/sample-sections.json", import.meta.url).pathname;
const spec = JSON.parse(readFileSync(specPath, "utf8"));
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { (c ? pass++ : fail++); console.log(`${c ? " ok " : "FAIL"}  ${n}${c ? "" : "  <- " + x}`); };

const py = JSON.parse(execFileSync("python3", [new URL("./testdata/python_side.py", import.meta.url).pathname, pdfPath, specPath],
  { maxBuffer: 256 * 1024 * 1024 }).toString());
const t0 = Date.now();
const js = await PdfExtract.extract(pdfjsLib, readFileSync(pdfPath), { sections: spec });
console.log(`  (browser extractor: ${js.stats.pages} pages in ${((Date.now() - t0) / 1000).toFixed(1)}s)`);

const flat = c => c.lessons.concat(c.reference).flatMap(l => [`T|${l.id}|${l.name}`].concat(
  Object.entries(l.sections).flatMap(([role, bl]) => bl.flatMap(b =>
    [`H|${l.id}|${role}|${b.h}|${b.of}|${b.sub}|${b.hi || ""}|${b.oi || ""}`].concat(b.p.map(p => `P|${l.id}|${role}|${p.b ? "*" : ""}${p.i}|${p.t}`))))));
const a = flat(py), b = flat(js);
ok("same chapters", js.lessons.length === py.lessons.length && js.reference.length === py.reference.length,
   `${js.lessons.length}/${js.reference.length} vs ${py.lessons.length}/${py.reference.length}`);
/* Rows compared as sets, so one extra or missing row doesn't shift every
   comparison after it. On the sample manual everything must match; on the
   real manual a handful of rows may differ where pdf.js gets spacing right
   that pdfminer doesn't, or on diagram pages that read as jumbled text
   either way. */
const bs = new Set(b), as = new Set(a);
const onlyPy = a.filter(x => !bs.has(x)), onlyJs = b.filter(x => !as.has(x));
const share = 1 - onlyPy.length / a.length;
const exact = !process.argv[2];
ok(`rows identical, ids included: ${a.length - onlyPy.length} of ${a.length} (${(100 * share).toFixed(2)}%)`,
   exact ? onlyPy.length === 0 && onlyJs.length === 0 : share >= 0.995,
   `${onlyPy.length} only in Python, ${onlyJs.length} only in the browser`);
if (onlyPy.length) {
  console.log(`  rows that differ (${onlyPy.length} / ${onlyJs.length}):`);
  onlyPy.slice(0, 6).forEach(x => console.log("    py: " + x.slice(0, 140)));
  onlyJs.slice(0, 6).forEach(x => console.log("    js: " + x.slice(0, 140)));
}

/* finding chapters by running header, without being told the pages */
const known = spec.map(({ first, last, ...k }) => k);
const pdf2 = await pdfjsLib.getDocument({ data: new Uint8Array(readFileSync(pdfPath)), fontExtraProperties: true }).promise;
const headers = [];
for (let i = 1; i <= pdf2.numPages; i++) headers.push(PdfExtract.titleOf((await PdfExtract.pageWords(await pdf2.getPage(i), pdfjsLib.OPS)).words));
/* as if the chapters had moved: the old page numbers are 5 pages out */
const m = PdfExtract.mapSections(headers, known, spec.map(x => ({ ...x, first: x.first + 5, last: x.last + 5 })), pdf2.numPages);
const got = Object.fromEntries(m.sections.map(s => [s.id, [s.first, s.last]]));
const want = Object.fromEntries(spec.map(s => [s.id, [s.first, s.last]]));
const wrong = Object.keys(want).filter(k => JSON.stringify(got[k]) !== JSON.stringify(want[k]));
ok("page ranges found from the chapter titles, even with every chapter moved", !wrong.length,
   wrong.slice(0, 8).map(k => `${k}: got ${got[k]} want ${want[k]}`).join("; ") + " " + m.warnings.join(" "));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
