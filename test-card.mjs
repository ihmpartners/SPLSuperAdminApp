/**
 * test-card.mjs — the record card: the browser reader for a BGA card .docx
 * against build_content.parse_card(); the card's own Word master round trip
 * (including a LibreOffice re-save); adding, moving and hiding lines with
 * ids that never shift; the three-way merge for a new BGA card.
 *   node test-card.mjs [BGA-card.docx]
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainFile } from "./main-repo.mjs";
const require = createRequire(import.meta.url);
const C = require("./manual-core.cjs"), PE = require("./pdf-extract.cjs"), JSZip = require("jszip");
const corrections = JSON.parse(readFileSync(mainFile("corrections.json"), "utf8"));
const content = C.normalise(JSON.parse(readFileSync(mainFile("content.json"), "utf8")));
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { (c ? pass++ : fail++); console.log(`${c ? " ok " : "FAIL"}  ${n}${c ? "" : "  <- " + x}`); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dir = mkdtempSync(join(tmpdir(), "card-"));
const here = p => new URL(p, import.meta.url).pathname;

/* ------------------------------------------------ reading a BGA card .docx */
const docxPath = process.argv[2] || join(dir, "sample-card.docx");
if (!process.argv[2]) execFileSync("python3", [here("./testdata/make_sample_card.py"), docxPath]);
const py = JSON.parse(execFileSync("python3", [here("./testdata/python_card.py"), docxPath]).toString());
const js = await PE.readCardDocx(JSZip, readFileSync(docxPath), { parseXml: C.parseXml, corrections });
const sig = card => card.map(g => [g.id, g.title, g.lessons.join(","), g.items.map(i => [i.id, i.t, i.kind, i.who])]);
ok(`card reader matches parse_card: ${js.length} sections, ${js.flatMap(g => g.items).length} lines`, eq(sig(js), sig(py)),
   JSON.stringify(sig(js)).slice(0, 300) + "\n   vs " + JSON.stringify(sig(py)).slice(0, 300));
if (!eq(sig(js), sig(py))) {
  const a = sig(py).flatMap(g => g[3].map(i => i.join(" | "))), b = sig(js).flatMap(g => g[3].map(i => i.join(" | ")));
  a.filter(x => !b.includes(x)).slice(0, 5).forEach(x => console.log("    py:", x));
  b.filter(x => !a.includes(x)).slice(0, 5).forEach(x => console.log("    js:", x));
}

/* ------------------------------------------------ the card's Word master */
const card = content.card, lessons = content.lessons;
const before = C.cardRowsFull(card, lessons);
const docx = await C.buildCardDocx(JSZip, card, { lessons, version: "4", date: "10/12/2026" });
const back = await C.parseCardDocx(JSZip, docx, card, { lessons });
ok("an unedited card export reads back with no changes", C.compareCard(before, back.rows).length === 0 && !back.problems.length,
   JSON.stringify(C.compareCard(before, back.rows).slice(0, 2)) + JSON.stringify(back.problems));
ok("the card file carries its version", back.version === "4");
ok("milestone line keeps a single box", back.rows.find(r => r.kind === "milestone")?.boxes.brief === null);

/* edit like a person would: reword, add a line and a section, move a line,
   hide a box, change who signs off, delete a line */
const zip = await JSZip.loadAsync(docx);
let xml = await zip.file("word/document.xml").async("string");
const X = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const rowAt = id => { const k = xml.indexOf(`>${id}<`); return [xml.lastIndexOf("<w:tr>", k), xml.indexOf("</w:tr>", k) + 7]; };
const cellsOf = r => [...r.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(m => m[0]);
const setCell = (id, col, text) => { const [s, e] = rowAt(id); const r = xml.slice(s, e);
  const ms = [...r.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)], m = ms[col];
  const nc = m[0].replace(/<w:p>[\s\S]*<\/w:p>/, `<w:p><w:r><w:t xml:space="preserve">${X(text)}</w:t></w:r></w:p>`);
  const nr = r.slice(0, m.index) + nc + r.slice(m.index + m[0].length);
  xml = xml.slice(0, s) + nr + xml.slice(e); };
const mkRow = cells => `<w:tr>${cells.map(t => `<w:tc><w:tcPr/><w:p><w:r><w:t xml:space="preserve">${X(t)}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`;
const g3 = card[3], it0 = g3.items[0], it1 = g3.items[1], it2 = g3.items[2], last = card[card.length - 1];
setCell(it0.id, 1, it0.t + " (club wording)");
setCell(it1.id, 2, "FI(S)");
setCell(it2.id, 6, "");                                   // hide A on it2
{ const [s, e] = rowAt(it1.id); const r = xml.slice(s, e); xml = xml.slice(0, s) + xml.slice(e);       // move it1 ...
  const [s2, e2] = rowAt(it2.id); xml = xml.slice(0, e2) + r + xml.slice(e2); }                        // ... below it2
{ const [, e] = rowAt(it2.id); xml = xml.slice(0, e) + mkRow(["", "Cable break drill on the ground", "", "Flight", "Y", "Y", "", "Y", "Y"]) + xml.slice(e); }
{ const id = card[5].items[3].id; const [s, e] = rowAt(id); xml = xml.slice(0, s) + xml.slice(e); }   // delete a line
xml = xml.replace("</w:tbl>", mkRow(["", "Club extras", "1, 2", "Section", "", "", "", "", "Y"]) + mkRow(["", "Hangar packing", "", "Note", "", "", "", "", "Y"]) + "</w:tbl>");
zip.file("word/document.xml", xml);
const edited = await zip.generateAsync({ type: "uint8array" });
const imp = await C.parseCardDocx(JSZip, edited, card, { lessons });
ok("edited card imports cleanly", !imp.problems.length, JSON.stringify(imp.problems));
const ch = C.compareCard(before, imp.rows);
const has = (k, f = () => true) => ch.some(c => c.kind === k && f(c));
ok("reworded line found", has("card-text", c => c.id === it0.id));
ok("who-signs-off change found", has("card-who", c => c.id === it1.id && c.after === "FI(S)"));
ok("hidden A box found", has("card-box", c => c.id === it2.id && c.box === "attempt" && c.shown === false));
ok("moved line found", has("card-moved", c => c.id === it1.id));
ok("new line found, with a fresh id", has("card-added", c => c.row.text.startsWith("Cable break") && /^c_n[0-9a-z]{8}$/.test(c.id)));
ok("new section found, with a fresh id", has("card-added", c => c.row.type === "group" && /^grp_n/.test(c.id)));
ok("deleted line found", has("card-deleted", c => c.id === card[5].items[3].id));
const after = C.rowsToCardFull(C.applyCardChanges(before, imp.rows, ch, new Set(ch.map(c => c.key))), card, lessons);
const g3n = after.find(g => g.id === g3.id);
ok("applied: order inside the section", eq(g3n.items.slice(0, 4).map(i => i.id), [it0.id, it2.id, g3n.items[2].id, it1.id]) && g3n.items[2].t.startsWith("Cable break"));
ok("applied: every existing line keeps its id", card.flatMap(g => g.items).filter(i => i.id !== card[5].items[3].id).every(i => after.some(g => g.items.some(j => j.id === i.id))));
ok("applied: box and who", eq(g3n.items.find(i => i.id === it2.id).nobox, ["attempt"]) && g3n.items.find(i => i.id === it1.id).who === "FI(S)");
const club = after[after.length - 1];
ok("applied: new section with its exercises and line", club.title === "Club extras" && eq(club.lessons, ["L1", "L2"]) && club.items[0].kind === "note");
const refused = C.rowsToCardFull(C.applyCardChanges(before, imp.rows, ch, new Set(ch.filter(c => c.kind !== "card-deleted" && c.kind !== "card-moved").map(c => c.key))), card, lessons);
const g5 = refused.find(g => g.id === card[5].id);
ok("refused deletion and move put lines back where they were", g5.items[3].id === card[5].items[3].id &&
   eq(refused.find(g => g.id === g3.id).items.slice(0, 3).map(i => i.id), [it0.id, it1.id, it2.id]));

/* a real word processor's re-save */
const soffice = ["soffice", "libreoffice"].find(b => { try { execFileSync("which", [b]); return true; } catch { return false; } });
if (soffice) {
  writeFileSync(join(dir, "edited.docx"), edited);
  execFileSync(soffice, ["--headless", "--convert-to", "docx:MS Word 2007 XML", "--outdir", join(dir, "re"), join(dir, "edited.docx")], { stdio: "ignore", timeout: 240000 });
  const re = await C.parseCardDocx(JSZip, readFileSync(join(dir, "re", "edited.docx")), card, { lessons });
  const k = cs => cs.map(c => c.kind + ":" + (/^(c_n|grp_n)/.test(c.id) ? "new" : c.id)).sort().join(",");
  ok("LibreOffice re-save reads the same changes", k(C.compareCard(before, re.rows)) === k(ch), k(C.compareCard(before, re.rows)).slice(0, 200));
}

/* ------------------------------------------------ club sections document */
const clubCard = [{ id: "cs_abc_fly", title: "Additional flying requirements", lessons: [], items: [{ id: "cl_abc_00000001", t: "Field landing check in the motor glider", kind: "flight", who: "FI(S)" }] },
                  { id: "cs_abc_proc", title: "Club processes and procedures", lessons: [], items: [] }];
const cdoc = await C.buildCardDocx(JSZip, clubCard, { title: "Vale GC — club sections", club: true, version: "1" });
const cz = await JSZip.loadAsync(cdoc); let cx = await cz.file("word/document.xml").async("string");
cx = cx.replace("</w:tbl>", mkRow(["", "Rigging the club two-seater", "", "Flight", "Y", "Y", "", "Y", "Y"]) + mkRow(["", "Extra section", "", "Section", "", "", "", "", "Y"]) + "</w:tbl>");
cz.file("word/document.xml", cx);
const cimp = await C.parseCardDocx(JSZip, await cz.generateAsync({ type: "uint8array" }), clubCard, { club: true, idPrefix: "cl_abc_" });
ok("club document: new line gets the club's id prefix", cimp.rows.some(r => r.text === "Rigging the club two-seater" && /^cl_abc_[0-9a-z]{8}$/.test(r.id)));
ok("club document: a third section is refused", !cimp.rows.some(r => r.text === "Extra section") && cimp.problems.some(p => /two/.test(p.msg)));

/* ------------------------------------------------ three-way: a new BGA card */
{
  const sampleV1 = join(dir, "v1.docx"), sampleV2 = join(dir, "v2.docx");
  execFileSync("python3", [here("./testdata/make_sample_card.py"), sampleV1]);
  execFileSync("python3", [here("./testdata/make_sample_card.py"), sampleV2, "v2"]);
  const old = await PE.readCardDocx(JSZip, readFileSync(sampleV1), { parseXml: C.parseXml, corrections });
  const nw = await PE.readCardDocx(JSZip, readFileSync(sampleV2), { parseXml: C.parseXml, corrections });
  const L = [{ id: "L1", ref: "1" }, { id: "L9", ref: "9" }];
  const oldR = C.cardRowsFull(old, L);
  // the club master: one line reworded by the club, a club line added, a milestone
  const mR = oldR.map(r => ({ ...r, boxes: r.boxes && { ...r.boxes } }));
  mR.find(r => r.text === "Straight flight").text = "Straight flight (club)";
  const stallIdx = mR.findIndex(r => r.text === "Recovery from the stall with minimum height loss");
  mR.splice(stallIdx + 1, 0, { id: "c_nclub0001", type: "item", text: "Club: stall in the motor glider", who: "", kind: "flight", show: true, boxes: { brief: true, taught: true, attempt: true, sat: true } });
  mR.push({ id: "c_nmile0001", type: "item", text: "First solo completed", who: "", kind: "milestone", show: true, boxes: { brief: null, taught: null, attempt: null, sat: true } });
  const tw = C.cardThreeWay(oldR, C.cardRowsFull(nw, L), mR);
  const kinds = tw.map(c => c.kind + (c.auto ? "+" : "") + (c.conflict ? "!" : "")).sort();
  ok("new BGA card: reworded, added and removed lines found", eq(kinds, ["bga-added+", "bga-deleted+", "bga-text+"]), kinds.join(","));
  const res = C.applyCardThreeWay(mR, tw, new Set(tw.map(c => c.key)));
  const after2 = res.rows;
  const stall = oldR.find(r => r.text === "Stall symptoms");
  ok("the reworded line keeps its id", after2.some(r => r.id === stall.id && r.text === "Stall symptoms and recognition"));
  const added = after2.find(r => r.text === "Stalling in the turn");
  ok("a new BGA line gets a fresh id, never a positional one", added && /^c_n/.test(added.id));
  ok("club wording, club line and milestone all survive", after2.some(r => r.text === "Straight flight (club)") &&
     after2.some(r => r.id === "c_nclub0001") && after2.some(r => r.id === "c_nmile0001"));
  ok("the dropped BGA line is gone", !after2.some(r => r.text === "Rudder only turns (demonstration)"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
