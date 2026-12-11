/**
 * test-bga.mjs — a new BGA edition, end to end, through the super-admin page:
 * a master made from edition 1 of the sample manual, a club edit on top, then
 * edition 2 uploaded as a PDF and read in the page by pdf.js. The BGA's own
 * changes in places the club never touched arrive ticked; the one paragraph
 * both changed is a conflict, left unticked, so the club wording survives.
 *
 *   node build.mjs && node --experimental-sqlite test-bga.mjs
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { mainFile } from "./main-repo.mjs";
const worker = (await import(mainFile("server/worker.js"))).default;

const require = createRequire(import.meta.url);
const JSZip = require("jszip");
const C = require("./manual-core.cjs");
const PdfExtract = require("./pdf-extract.cjs");
const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js");
globalThis.DEFAULT_CORRECTIONS = null;

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(mainFile("server/schema.sql"), "utf8"));
const prep = sql => { let p = []; const a = {
  bind(...x){ p = x.map(v => v === undefined ? null : v); return a; },
  run(){ db.prepare(sql).run(...p); return {}; }, all(){ return { results: db.prepare(sql).all(...p) }; },
  first(){ return db.prepare(sql).get(...p) ?? null; } }; return a; };
const store = new Map();
const env = { SUPER_ADMIN_KEY: "k", RELEASES: { async put(k, v){ store.set(k, v); },
  async get(k){ return store.has(k) ? { body: store.get(k), text: async () => store.get(k) } : null; } },
  DB: { prepare: prep, batch: s => s.forEach(x => x.run()) } };
const SRV = "https://club.example";
const call = (p, o = {}) => worker.fetch(new Request(SRV + p, o), env);
const sa = { "x-admin-key": "k", "content-type": "application/json" };
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { (c ? pass++ : fail++); console.log(`${c ? " ok " : "FAIL"}  ${n}${c ? "" : "  <- " + x}`); };
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, what, ms = 20000){ const t = Date.now();
  while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch {} await tick(); } throw new Error("timed out: " + what); }

/* edition 1 -> master v1, baseline = edition 1 */
const spec = JSON.parse(readFileSync(new URL("./testdata/sample-sections.json", import.meta.url), "utf8"));
const ed1 = await PdfExtract.extract(pdfjsLib, readFileSync(new URL("./testdata/sample-manual.pdf", import.meta.url)), { sections: spec });
const card = JSON.parse(readFileSync(mainFile("content.json"), "utf8")).card.slice(0, 2);
const base = C.normalise({ meta: { manual: "Sample manual, edition 1" }, lessons: ed1.lessons, reference: ed1.reference, card });
let r = await (await call("/superadmin/manual/publish", { method: "POST", headers: sa, body: JSON.stringify({
  source: "initial", content: base, bga: { label: "Sample manual, edition 1", content: base } }) })).json();
ok("master v1 from edition 1", r.version === 1);

/* the club rewords one TEM paragraph -> master v2 */
const rows = C.contentToRows(base);
const tem = rows.lessons.L8.find(x => x.role === "tem" && x.type === "paragraph");
tem.text = "Other traffic in the circuit area, including winch cables.";
const clubAdded = { id: "L8.nclub0001", type: "paragraph", role: "intro", text: "Club note: we fly a right-hand circuit." };
rows.lessons.L8.splice(3, 0, clubAdded);
const v2 = C.rowsToContent(rows, base);
r = await (await call("/superadmin/manual/publish", { method: "POST", headers: sa, body: JSON.stringify({ source: "word", base_version: 1, content: v2 }) })).json();
ok("club edits as v2", r.version === 2 && r.tag === "minor");

/* the console reads edition 2 */
const html = readFileSync(new URL("./public/index.html", import.meta.url), "utf8").replace(/<script src="https:\/\/cdnjs[^"]+"><\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "dangerously", url: "https://console.example/", beforeParse(w){
  w.JSZip = JSZip; w.pdfjsLib = pdfjsLib;
  w.fetch = (u, o = {}) => worker.fetch(new Request(u, { method: o.method, headers: o.headers, body: o.body }), env);
  w.localStorage.setItem("imsoaring-sa-server", SRV); w.sessionStorage.setItem("imsoaring-sa-key", "k"); w.confirm = () => true; } });
const w = dom.window, d = w.document;
const text = () => d.getElementById("view").textContent;
await waitFor(() => d.getElementById("dlword"), "console ready");
d.querySelector('#tabs [data-tab="bga"]').click();
await waitFor(() => d.getElementById("pdfgo"), "BGA screen");
ok("the screen names the edition the master is based on", text().includes("Sample manual, edition 1"));
const pdf2 = readFileSync(new URL("./testdata/sample-manual-v2.pdf", import.meta.url));
Object.defineProperty(d.getElementById("pdf"), "files", { value: [{ name: "sample-v2.pdf",
  arrayBuffer: async () => pdf2.buffer.slice(pdf2.byteOffset, pdf2.byteOffset + pdf2.byteLength) }] });
d.getElementById("pdflabel").value = "Sample manual, edition 2";
d.getElementById("pdfgo").click();
await waitFor(() => d.getElementById("rvpub"), "the three-way review").catch(e => { console.log("VIEW:", JSON.stringify(text().replace(/\s+/g, " ").slice(0, 1500))); throw e; });

const boxes = [...d.querySelectorAll("[data-key]")];
const card_ = k => boxes.find(b => b.dataset.key.includes(k));
ok("five changes found (the BGA dropped the debrief paragraph and with it its heading)", boxes.length === 5 && boxes.some(b => b.closest(".chg").textContent.includes("De-Briefing")), boxes.map(b => b.dataset.key).join(", "));
const reworded = boxes.find(b => b.closest(".chg").textContent.includes("first flight"));
ok("BGA rewording of an untouched paragraph is ticked", reworded && reworded.checked && reworded.closest(".chg").classList.contains("auto"));
const added = boxes.find(b => b.closest(".chg").textContent.includes("ground feature"));
ok("a new BGA paragraph is ticked", added && added.checked);
const removed = boxes.find(b => b.closest(".chg").textContent.includes("Review the use of rudder"));
ok("a paragraph the BGA dropped is ticked for removal", removed && removed.checked);
const conflict = boxes.find(b => b.closest(".chg").classList.contains("conflict"));
ok("the paragraph both changed is a conflict, unticked", conflict && !conflict.checked &&
   conflict.closest(".chg").textContent.includes("winch cables") && conflict.closest(".chg").textContent.includes("very good lookout"));
ok("the tag will be New instructors manual", text().includes("New instructors manual"));

d.getElementById("rvpub").click();
await waitFor(() => text().includes("Version 3"), "version 3");
const idx = await (await call("/superadmin/manual", { headers: sa })).json();
ok("published as v3, tagged as a new manual", idx.current.version === 3 && idx.current.tag === "manual" && idx.current.source === "bga-pdf");
ok("the baseline is now edition 2", idx.bga.label === "Sample manual, edition 2");
const v3 = await (await call("/superadmin/manual/content?v=3", { headers: sa })).json();
const l8 = C.contentToRows(v3).lessons.L8;
const texts = l8.map(x => x.text);
ok("the BGA rewording is in", texts.some(t => t.endsWith("taught from the first flight.")));
ok("the club wording survived the conflict", texts.includes("Other traffic in the circuit area, including winch cables."));
ok("the club's own added paragraph survived", texts.includes("Club note: we fly a right-hand circuit."));
ok("the dropped paragraph is gone", !texts.includes("Review the use of rudder."));
const ti = texts.indexOf("The trainee flies a series of turns in each direction.");
ok("the new BGA paragraph sits right after its neighbour", texts[ti + 1] === "Include turns onto a ground feature as the trainee progresses.");
const bgaNow = await (await call("/superadmin/manual/bga", { headers: sa })).json();
ok("the stored baseline holds edition 2's text, not the club's", JSON.stringify(bgaNow).includes("very good lookout") &&
   !JSON.stringify(bgaNow).includes("winch cables"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
