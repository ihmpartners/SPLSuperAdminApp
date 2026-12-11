// Tests for manual-core: rows round trip, Word export/import (including a
// real re-save through LibreOffice), change review, folding phone edits and
// the three-way merge for a new BGA edition.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mainFile } from "./main-repo.mjs";

const require = createRequire(import.meta.url);
const C = require("./manual-core.cjs");
const JSZip = require("jszip");
const here = dirname(fileURLToPath(import.meta.url));
const content = JSON.parse(readFileSync(mainFile("content.json"), "utf8"));

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log(" ok  ", name); } else { fail++; console.log(" FAIL", name, extra ?? ""); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const labels = Object.fromEntries(content.lessons.concat(content.reference).map(l => [l.id, `${l.ref} ${l.name}`]));

// --------------------------------------------------------------- rows model
const master = C.normalise(content);
ok(eq(C.contentToRows(C.normalise(master)), C.contentToRows(master)), "normalise is stable (rows -> content -> rows)");
const mr = C.contentToRows(master);
const ids = Object.values(mr.lessons).flat().map(r => r.id);
ok(ids.length === new Set(ids).size, "every row id is unique", ids.length);
ok(master.lessons.every((l, i) => l.ref === content.lessons[i].ref && l.refcards === undefined
   ? true : eq(l.refcards, content.lessons[i].refcards)), "reference cards carried through untouched");
const paras = o => o.lessons.concat(o.reference).flatMap(l =>
  C.ROLE_ORDER.flatMap(r => (l.sections[r] || []).flatMap(b => b.p)));
ok(paras(master).length === paras(content).length, "no paragraph lost in normalising", `${paras(master).length} vs ${paras(content).length}`);
ok(eq(paras(master).map(p => p.t), paras(content).map(p => p.t)), "paragraph text and order unchanged");
ok(C.contentToRows(content).card.length === mr.card.length, "card rows preserved");

// --------------------------------------------------------- docx round trip
const docx = await C.buildDocx(JSZip, master, { version: "7", date: "10/12/2026", baseline: content, includeCard: true });
const dir = mkdtempSync(join(tmpdir(), "mcore-"));
const path = join(dir, "master.docx");
writeFileSync(path, docx);
ok(docx.length > 50000, "docx built", docx.length);

const parsed = C.fillMissing(await C.parseDocx(JSZip, docx, master), mr);
ok(parsed.version === "7", "version read back from document properties");
ok(parsed.problems.length === 0, "clean file imports without problems", JSON.stringify(parsed.problems.slice(0, 3)));
const none = C.compare(mr, C.assignNewIds(parsed), labels);
ok(none.length === 0, "unedited export compares as no changes", JSON.stringify(none.slice(0, 3)));

// ----------------------------------------- simulate editing the XML in Word
const zip = await JSZip.loadAsync(docx);
let xml = await zip.file("word/document.xml").async("string");
const L9 = mr.lessons.L9;
const target = L9.find(r => r.type === "paragraph" && r.text.length > 40);
const bulletRow = L9.find(r => r.type === "bullet");
const doomed = L9.filter(r => r.type === "paragraph")[3];
const titleRow = L9[0];
const X = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const swapText = (from, to) => { const k = xml.indexOf(`>${X(from)}<`); if (k < 0) throw new Error("not found: " + from.slice(0, 40)); xml = xml.slice(0, k + 1) + X(to) + xml.slice(k + 1 + X(from).length); };
swapText(target.text, "EDITED IN WORD. " + target.text);
swapText(titleRow.text, "Slow flight, stalling and recovery");
// change Bullet -> Paragraph on one row: find its row by id cell then the Type cell after it
{
  const k = xml.indexOf(`>${bulletRow.id}<`); const t = xml.indexOf(">Bullet<", k);
  xml = xml.slice(0, t) + ">Paragraph<" + xml.slice(t + 8);
}
// delete a row entirely
{
  const k = xml.indexOf(`>${doomed.id}<`); const s = xml.lastIndexOf("<w:tr>", k); const e = xml.indexOf("</w:tr>", k) + 7;
  xml = xml.slice(0, s) + xml.slice(e);
}
// add a row with a blank ID right after the edited paragraph, with two lines
{
  const k = xml.indexOf(`>${target.id}<`); const e = xml.indexOf("</w:tr>", k) + 7;
  const c = (t) => `<w:tc><w:tcPr><w:tcW w:w="1000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
  const added = `<w:tr>${c("")}${c("Bullet")}<w:tc><w:tcPr/><w:p><w:r><w:t>Club note: brief the</w:t></w:r></w:p><w:p><w:r><w:t>winch signals first.</w:t></w:r></w:p></w:tc></w:tr>`;
  xml = xml.slice(0, e) + added + xml.slice(e);
}
// tracked change: an insertion inside another paragraph's text is read as accepted
{
  const other = L9.filter(r => r.type === "paragraph")[6];
  const k = xml.indexOf(`>${X(other.text)}<`);
  const runEnd = xml.indexOf("</w:r>", k) + 6;
  xml = xml.slice(0, runEnd) + `<w:ins w:id="9" w:author="CFI" w:date="2026-12-10T10:00:00Z"><w:r><w:t xml:space="preserve"> (tracked)</w:t></w:r></w:ins>` + xml.slice(runEnd);
  globalThis.__tracked = other;
}
// card: hide the A box on c3_3 and hide line c3_6
{
  const row = id => { const k = xml.indexOf(`>${id}<`); return [xml.lastIndexOf("<w:tr>", k), xml.indexOf("</w:tr>", k) + 7]; };
  let [s, e] = row("c3_3"); let r = xml.slice(s, e);
  const ys = [...r.matchAll(/>Y</g)].map(m => m.index);
  r = r.slice(0, ys[2]) + "><" + r.slice(ys[2] + 3);           // third Y = A column
  xml = xml.slice(0, s) + r + xml.slice(e);
  [s, e] = row("c3_6"); r = xml.slice(s, e);
  const lastY = r.lastIndexOf(">Y<"); r = r.slice(0, lastY) + ">N<" + r.slice(lastY + 3);
  xml = xml.slice(0, s) + r + xml.slice(e);
}
zip.file("word/document.xml", xml);
const edited = await zip.generateAsync({ type: "uint8array" });

const imp = C.assignNewIds(C.fillMissing(await C.parseDocx(JSZip, edited, master), mr));
ok(imp.problems.length === 0, "edited file imports without problems", JSON.stringify(imp.problems));
const ch = C.compare(mr, imp, labels);
const kinds = ch.map(c => c.kind).sort();
ok(ch.some(c => c.kind === "text" && c.id === target.id && c.after.startsWith("EDITED IN WORD.")), "text edit detected");
ok(ch.some(c => c.kind === "text" && c.id === titleRow.id && c.after === "Slow flight, stalling and recovery"), "lesson title edit detected");
ok(ch.some(c => c.kind === "type" && c.id === bulletRow.id && c.after === "paragraph"), "bullet -> paragraph detected");
ok(ch.some(c => c.kind === "deleted" && c.id === doomed.id), "deleted row detected");
const add = ch.find(c => c.kind === "added");
ok(add && add.row.text === "Club note: brief the\nwinch signals first." && add.row.type === "bullet" && add.after === target.id,
   "added row with two lines detected, placed after its neighbour", JSON.stringify(add));
ok(ch.some(c => c.kind === "text" && c.id === globalThis.__tracked.id && c.after.endsWith("(tracked)")), "tracked insertion read as accepted");
ok(ch.some(c => c.kind === "card-box" && c.id === "c3_3" && c.box === "attempt" && c.shown === false), "card box hidden detected");
ok(ch.some(c => c.kind === "card-show" && c.id === "c3_6" && c.show === false), "card line hidden detected");
ok(ch.length === 8, "exactly the eight edits, nothing spurious", kinds.join(","));

// accept everything
const all = new Set(ch.map(c => c.key));
const next = C.rowsToContent(C.applyChanges(mr, imp, ch, all), master);
const l9 = next.lessons.find(l => l.id === "L9");
ok(l9.name === "Slow flight, stalling and recovery" && l9.ti === "L9.title", "accepted: lesson renamed");
const np = Object.values(l9.sections).flat().flatMap(b => b.p);
ok(np.some(p => p.t.startsWith("EDITED IN WORD.")), "accepted: text in content");
ok(!np.some(p => p.i === doomed.id), "accepted: deleted paragraph gone");
const addedP = np.find(p => p.t.startsWith("Club note"));
ok(addedP && addedP.b === true && /^L9\.n[0-9a-z]{8}$/.test(addedP.i), "accepted: new bullet with a fresh id", addedP && addedP.i);
const nIdx = np.findIndex(p => p.i === target.id);
ok(np[nIdx + 1] === addedP, "accepted: new row sits right after its neighbour");
ok(np.find(p => p.i === bulletRow.id).b === false, "accepted: bullet became paragraph");
const c33 = next.card.flatMap(g => g.items).find(i => i.id === "c3_3");
const c36 = next.card.flatMap(g => g.items).find(i => i.id === "c3_6");
ok(eq(c33.nobox, ["attempt"]) && c36.hidden === 1, "accepted: card flags in content");

// accept everything except the deletion and the title
const some = new Set(ch.filter(c => !(c.kind === "deleted") && c.id !== titleRow.id).map(c => c.key));
const part = C.rowsToContent(C.applyChanges(mr, imp, ch, some), master);
const p9 = part.lessons.find(l => l.id === "L9");
const pp = Object.values(p9.sections).flat().flatMap(b => b.p);
ok(p9.name === titleRow.text, "refused: title kept");
const di = pp.findIndex(p => p.i === doomed.id);
const orig = Object.values(master.lessons.find(l => l.id === "L9").sections).flat().flatMap(b => b.p);
const oi = orig.findIndex(p => p.i === doomed.id);
ok(di >= 0 && pp[di - 1].i === orig[oi - 1].i, "refused deletion restored in its old place");
ok(pp.some(p => p.t.startsWith("EDITED IN WORD.")), "other changes still applied");

// ------------------------------------- a real word processor's re-save
const soffice = ["soffice", "libreoffice"].find(b => { try { execFileSync("which", [b]); return true; } catch { return false; } });
if (soffice) {
  const out = join(dir, "resaved");
  writeFileSync(join(dir, "edited.docx"), edited);
  execFileSync(soffice, ["--headless", "--convert-to", "docx:MS Word 2007 XML", "--outdir", out, join(dir, "edited.docx")], { stdio: "ignore", timeout: 240000 });
  const resaved = readFileSync(join(out, "edited.docx"));
  const imp2 = C.assignNewIds(C.fillMissing(await C.parseDocx(JSZip, resaved, master), mr));
  const ch2 = C.compare(mr, imp2, labels);
  const sig = cs => cs.map(c => c.kind + ":" + (c.id && !c.id.includes(".n") ? c.id : "") + ":" + (c.after ?? c.shown ?? c.show ?? "")).sort();
  ok(eq(sig(ch2), sig(ch)), "LibreOffice re-save: same eight changes, nothing else",
     JSON.stringify(sig(ch2).filter(s => !sig(ch).includes(s)).slice(0, 4)));
  ok(imp2.version === "7", "LibreOffice keeps the version property");
} else console.log(" skip  LibreOffice not installed");

// ------------------------------------------------------------ fold edits
const p0 = L9.find(r => r.type === "paragraph");
const folded = C.foldEdits(master, [
  { id: p0.id, text: "Phone correction.", bullet: 1 },
  { id: "L9.deadbeef", text: "matches nothing" },
  { id: "c3_0", text: "Winch launching – theory" },
], [{ id: "c3_1#sat!boxes", kind: "boxes", hidden: 1 }, { id: "grp_x", kind: "group", hidden: 1 }]);
const fp = Object.values(folded.content.lessons.find(l => l.id === "L9").sections).flat().flatMap(b => b.p).find(p => p.i === p0.id);
ok(fp.t === "Phone correction." && fp.b === true, "fold: paragraph text and bullet flag");
ok(folded.content.card.flatMap(g => g.items).find(i => i.id === "c3_0").t === "Winch launching – theory", "fold: card line wording");
ok(eq(folded.content.card.flatMap(g => g.items).find(i => i.id === "c3_1").nobox, ["sat"]), "fold: hidden box");
ok(eq(folded.unmatched.sort(), ["L9.deadbeef", "grp_x"]), "fold: unmatched ids reported", folded.unmatched);

// ------------------------------------------------------------ three-way
{
  const oldB = C.contentToRows(master);
  const newB = JSON.parse(JSON.stringify(oldB));
  const club = JSON.parse(JSON.stringify(oldB));
  const n9 = newB.lessons.L9, c9 = club.lessons.L9;
  const ps = n9.filter(r => r.type === "paragraph");
  // BGA rewords two paragraphs; the club had already edited the second
  const a = { ...ps[1] }, b = { ...ps[2] };
  n9.find(r => r.id === a.id).text = a.text.replace(/\.$/, "") + " — revised by the BGA.";
  n9.find(r => r.id === b.id).text = b.text + " BGA addition.";
  c9.find(r => r.id === b.id).text = "Club wording.";
  // new extraction gives fresh ids, as a re-extraction would for changed text
  n9.find(r => r.text.endsWith("revised by the BGA.")).id = "L9.aaaaaaaa";
  n9.find(r => r.text.endsWith("BGA addition.")).id = "L9.bbbbbbbb";
  // BGA inserts a paragraph and drops one the club never touched
  const insAt = n9.findIndex(r => r.id === ps[4].id);
  n9.splice(insAt + 1, 0, { id: "L9.cccccccc", type: "paragraph", role: ps[4].role, text: "An entirely new BGA paragraph about stalling in turns." });
  const gone = ps[7];
  newB.lessons.L9 = n9.filter(r => r.id !== gone.id);
  // and the club added a row of its own, which the merge must not disturb
  c9.splice(3, 0, { id: "L9.nclub0001", type: "paragraph", role: c9[3].role, text: "Club-only paragraph." });

  const tw = C.threeWay(oldB, newB, club, labels);
  const k = kind => tw.filter(c => c.kind === kind);
  ok(k("bga-text").length === 2, "three-way: two BGA rewordings found", tw.map(c => c.kind).join(","));
  ok(k("bga-text").find(c => c.id === a.id)?.auto === true, "three-way: untouched paragraph is automatic");
  ok(k("bga-text").find(c => c.id === b.id)?.conflict === true, "three-way: club-edited paragraph is a conflict");
  ok(k("bga-added").length === 1 && k("bga-added")[0].after === ps[4].id, "three-way: insertion anchored after the right row");
  ok(k("bga-deleted").length === 1 && k("bga-deleted")[0].id === gone.id && k("bga-deleted")[0].auto, "three-way: deletion of untouched row");
  ok(tw.length === 4, "three-way: nothing else flagged", tw.length);
  const accept = new Set(tw.filter(c => c.auto).map(c => c.key));
  const merged = C.applyThreeWay(club, tw, accept);
  const m9 = merged.lessons.L9;
  ok(m9.find(r => r.id === a.id).text.endsWith("revised by the BGA."), "three-way: automatic change applied under the master's own id");
  ok(m9.find(r => r.id === b.id).text === "Club wording.", "three-way: unticked conflict keeps the club wording");
  ok(!m9.some(r => r.id === gone.id), "three-way: deleted row removed");
  ok(m9[m9.findIndex(r => r.id === ps[4].id) + 1].id === "L9.cccccccc", "three-way: new paragraph inserted in place");
  ok(m9.some(r => r.id === "L9.nclub0001"), "three-way: club-only row survives");
  const res = C.applyThreeWay(club, tw, new Set(tw.map(c => c.key)), { [`L9:bgatext:${b.id}`]: "Club and BGA wording combined." });
  ok(res.lessons.L9.find(r => r.id === b.id).text === "Club and BGA wording combined.", "three-way: resolved conflict wording used");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
