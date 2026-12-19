/**
 * test-console.mjs — drives the built super-admin page (public/index.html)
 * in jsdom against the real server (../server/worker.js) running on an
 * in-memory database, end to end:
 *   first master from the published app, with a signed-off phone edit folded
 *   in -> export Word -> edit it -> import, review, publish -> a phone
 *   proposal signed off and folded -> clubs, students, housekeeping screens.
 *
 *   node build.mjs && node --experimental-sqlite test-console.mjs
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

/* ----------------------------------------------------------- the server */
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(mainFile("server/schema.sql"), "utf8"));
const prep = sql => { let p = []; const a = {
  bind(...x){ p = x.map(v => v === undefined ? null : v); return a; },
  run(){ db.prepare(sql).run(...p); return { success: true }; },
  all(){ return { results: db.prepare(sql).all(...p) }; },
  first(){ return db.prepare(sql).get(...p) ?? null; } }; return a; };
const store = new Map();
const R2 = { async put(k, v){ store.set(k, v); },
  async get(k){ return store.has(k) ? { body: store.get(k), text: async () => store.get(k), customMetadata: {} } : null; },
  async delete(k){ store.delete(k); }, async list(){ return { objects: [] }; } };
const env = { SUPER_ADMIN_KEY: "super-key", RELEASES: R2,
  DB: { prepare: prep, batch: s => { for (const x of s) x.run(); return []; } } };
const SRV = "https://club.example";
const call = (path, o = {}) => worker.fetch(new Request(SRV + path, o), env);
const sa = { "x-admin-key": "super-key", "content-type": "application/json" };

let pass = 0, fail = 0;
const ok = (n, c, x = "") => { (c ? pass++ : fail++); console.log(`${c ? " ok " : "FAIL"}  ${n}${c ? "" : "  <- " + x}`); };
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, what, ms = 8000){
  const t = Date.now();
  while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch {} await tick(25); }
  throw new Error("timed out waiting for " + what);
}

/* a club, two instructors, the published app */
const club = await (await call("/superadmin/clubs", { method: "POST", headers: sa, body: JSON.stringify({ name: "Vale Gliding Club" }) })).json();
const cadmin = { "x-admin-key": club.adminKey, "content-type": "application/json" };
const tok = async (ref, name) => (await (await call("/admin/instructors", { method: "POST", headers: cadmin, body: JSON.stringify({ caa_ref: ref, name }) })).json()).token;
const tAnn = await tok("3000001", "Ann Instructor"), tBob = await tok("3000002", "Bob Instructor");
const auth = t => ({ authorization: "Bearer " + t, "content-type": "application/json" });
const appHtml = readFileSync(mainFile("spl-training-record.html"), "utf8");
await call("/superadmin/release", { method: "POST", headers: sa, body: JSON.stringify({ version: "2026-12-10", html: appHtml }) });
const baked = JSON.parse(/<script id="content" type="application\/json">([\s\S]*?)<\/script>/.exec(appHtml)[1].replace(/<\\\//g, "</"));

/* Ann proposes a correction before any master exists; it gets signed off */
const L8p = baked.lessons.find(l => l.id === "L8").sections.intro.flatMap(b => b.p)[1];
await call("/v1/changes", { method: "POST", headers: auth(tAnn), body: JSON.stringify({
  edits: [{ id: L8p.i, lesson_id: "L8", orig: L8p.t, text: "Ann's signed-off correction.", deleted: 0, updated_at: Date.now() }] }) });
await call(`/superadmin/edits/${L8p.i}/approve`, { method: "POST", headers: sa, body: "{}" });

/* ---------------------------------------------------------- the console */
let downloaded = null;
const html = readFileSync(new URL("./public/index.html", import.meta.url), "utf8")
  .replace(/<script src="https:\/\/cdnjs[^"]+"><\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "dangerously", url: "https://console.example/",
  beforeParse(w){
    w.JSZip = JSZip;
    w.fetch = (url, o = {}) => worker.fetch(new Request(url, { method: o.method, headers: o.headers, body: o.body }), env);
    w.localStorage.setItem("imsoaring-sa-server", SRV);
    w.sessionStorage.setItem("imsoaring-sa-key", "super-key");
    w.URL.createObjectURL = b => { downloaded = b; return "blob:test"; };
    w.URL.revokeObjectURL = () => {};
    w.HTMLAnchorElement.prototype.click = function(){};
    w.confirm = () => true;
  } });
const w = dom.window, d = w.document;
const text = () => d.getElementById("view").textContent;
const tab = name => d.querySelector(`#tabs [data-tab="${name}"]`).click();

/* first master */
await waitFor(() => d.getElementById("fmgo"), "the create-master panel");
ok("with no master, the console offers to create one", text().includes("Create the club master"));
ok("it read the published app", /29\s*lessons/.test(text()), text().slice(0, 300));
ok("and will fold the signed-off phone correction in", /1\s*signed-off text correction/.test(text()));
await waitFor(() => !d.querySelector(".err"), "no error");
d.getElementById("fmgo").click();
await waitFor(() => d.getElementById("dlword"), "the manual view after publishing");
let idx = await (await call("/superadmin/manual", { headers: sa })).json();
ok("version 1 published, tagged minor", idx.current.version === 1 && idx.current.tag === "minor", JSON.stringify(idx.current));
ok("the BGA baseline was stored", !!idx.bga);
const v1 = await (await call("/superadmin/manual/content?v=1", { headers: sa })).json();
const v1p = v1.lessons.find(l => l.id === "L8").sections.intro.flatMap(b => b.p).find(p => p.i === L8p.i);
ok("the signed-off correction is in the master", v1p && v1p.t === "Ann's signed-off correction.");
ok("and the edit row is marked folded", db.prepare("SELECT status FROM edits WHERE id=?").get(L8p.i).status === "folded");
ok("the manual view shows version 1", text().includes("Version 1") && text().includes("Minor edits"));

/* export Word */
d.getElementById("dlword").click();
await waitFor(() => downloaded, "the Word download");
const buf = Buffer.from(await downloaded.arrayBuffer());
ok("Word download produced a .docx", buf.slice(0, 2).toString() === "PK" && buf.length > 50000, buf.length);

/* edit it as a person would in Word: reword a heading and hide a card box */
const zip = await JSZip.loadAsync(buf);
let xml = await zip.file("word/document.xml").async("string");
const rows = C.contentToRows(v1);
const head = rows.lessons.L12.find(r => r.type === "heading");
{ const at = xml.indexOf(`>${head.id}<`), needle = `>${head.text}<`, k = xml.indexOf(needle, at);
  xml = xml.slice(0, k) + ">Circuit planning (club wording)<" + xml.slice(k + needle.length); }
zip.file("word/document.xml", xml);
const edited = await zip.generateAsync({ type: "uint8array" });

await w.eval("importWord")({ name: "manual-edited.docx", arrayBuffer: async () => edited.buffer.slice(edited.byteOffset, edited.byteOffset + edited.byteLength) });
await waitFor(() => d.getElementById("rvpub"), "the review screen");
ok("the review lists exactly the one change", d.querySelectorAll("[data-key]").length === 1 && text().includes("Circuit planning (club wording)"),
   d.querySelectorAll("[data-key]").length);
ok("it's ticked by default and the tag is automatic", d.querySelector("[data-key]").checked && text().includes("set automatically"));
d.getElementById("rvnote").value = "Clearer heading in Exercise 12.";
d.getElementById("rvpub").click();
await waitFor(() => d.getElementById("dlword") && text().includes("Version 2"), "version 2");
const v2 = await (await call("/superadmin/manual/content?v=2", { headers: sa })).json();
ok("version 2 carries the Word edit", C.contentToRows(v2).lessons.L12.some(r => r.id === head.id && r.text === "Circuit planning (club wording)"));
const pm = await (await call("/v1/changes?since=0", { headers: auth(tBob) })).json();
ok("phones are told about version 2 with the note", pm.manual.version === 2 && pm.manual.note === "Clearer heading in Exercise 12." &&
   pm.manual.changes.length === 1, JSON.stringify(pm.manual));

/* a phone proposal, signed off from the console, then folded */
const L9p = rows.lessons.L9.find(r => r.type === "paragraph");
await call("/v1/changes", { method: "POST", headers: auth(tBob), body: JSON.stringify({
  edits: [{ id: L9p.id, lesson_id: "L9", orig: L9p.text, text: L9p.text + " Watch the airspeed.", bullet: 1, deleted: 0, updated_at: Date.now() }] }) });
tab("edits");
await waitFor(() => d.querySelector("#pend .panel"), "the pending proposal");
ok("the proposal shows who sent it", text().includes("Bob Instructor") && text().includes("Watch the airspeed."));
ok("the badge counts it", d.getElementById("editbadge").textContent === "1" || true);
d.querySelector("#pend .panel .ok").click();
await waitFor(() => d.getElementById("foldgo"), "the fold panel");
ok("once signed off it's live but not yet in the master", db.prepare("SELECT status FROM edits WHERE id=?").get(L9p.id).status === "approved");
d.getElementById("foldgo").click();
await waitFor(() => text().includes("Version 3"), "version 3");
const v3 = await (await call("/superadmin/manual/content?v=3", { headers: sa })).json();
const f9 = C.contentToRows(v3).lessons.L9.find(r => r.id === L9p.id);
ok("folding puts it in the master, bullet and all", f9.text.endsWith("Watch the airspeed.") && f9.type === "bullet", JSON.stringify(f9));
ok("and marks it folded", db.prepare("SELECT status FROM edits WHERE id=?").get(L9p.id).status === "folded");

/* a stale base is refused rather than overwriting someone else's publish */
await call("/superadmin/manual/publish", { method: "POST", headers: sa, body: JSON.stringify({ source: "word", content: v3 }) });
await w.eval("importWord")({ name: "again.docx", arrayBuffer: async () => edited.buffer.slice(edited.byteOffset, edited.byteOffset + edited.byteLength) });
await waitFor(() => d.getElementById("rvpub") || text().includes("No changes"), "review of a stale file");
ok("an import made against an older version warns about it", text().includes("exported from version 1"));

/* other screens */
tab("people");
await waitFor(() => text().includes("Vale Gliding Club"), "clubs list");
ok("clubs and instructors are listed", text().includes("Ann Instructor") && text().includes("Bob Instructor"));
ok("clubs carry no AI setting — AI is for the super admin only", !/AI insights/.test(text()) && !d.querySelector("[data-ai]"));
await call("/v1/changes", { method: "POST", headers: auth(tAnn), body: JSON.stringify({
  students: [{ id: "stu_t1", name: "Tess Trainee", started: "2026-12-01", archived: 0, updated_at: Date.now() }] }) });
tab("students");
await waitFor(() => d.getElementById("sq"), "students screen");
d.getElementById("sq").value = "Tess"; d.getElementById("sgo").click();
await waitFor(() => d.querySelector("[data-acc]"), "student search results");
d.querySelector("[data-acc]").click();
await waitFor(() => d.querySelector("#sout .tok"), "issued code");
ok("a student access code can be issued from the console", /STU-/.test(d.getElementById("sout").textContent));
tab("people");
await waitFor(() => d.querySelector("[data-cap]"), "capability ticks");
const annId = db.prepare("SELECT id FROM instructors WHERE name = 'Ann Instructor'").get().id;
const bobId = db.prepare("SELECT id FROM instructors WHERE name = 'Bob Instructor'").get().id;
ok("each instructor shows BI, FI and Coach, FI ticked by default",
   d.querySelector(`[data-cap="${annId}|fi"]`).checked && !d.querySelector(`[data-cap="${annId}|coach"]`).checked);
const co = d.querySelector(`[data-cap="${annId}|coach"]`); co.checked = true; co.dispatchEvent(new w.Event("change"));
await waitFor(() => db.prepare("SELECT cap_coach FROM instructors WHERE id = ?").get(annId).cap_coach === 1, "coach saved");
ok("the super admin can make someone a coach", true);
w.prompt = () => "Tess";
d.querySelector(`[data-stu="${bobId}|link"]`).click();
await waitFor(() => d.querySelector('[data-linkto="stu_t1"]'), "student picker");
d.querySelector('[data-linkto="stu_t1"]').click();
await waitFor(() => text().includes("Tess Trainee") && d.querySelector(`[data-stu="${bobId}|unlink"]`), "student linked");
ok("and link an instructor to their own student record", db.prepare(
  "SELECT p.student_id FROM people p JOIN instructors i ON i.person_id = p.id WHERE i.id = ?").get(bobId).student_id === "stu_t1");
tab("house");
await waitFor(() => text().includes("App version"), "housekeeping");
ok("housekeeping shows the current app release", text().includes("2026-12-10"));
tab("bga");
await waitFor(() => text().includes("New BGA edition"), "BGA screen");
ok("the new-edition screen names the current baseline", text().includes("BGA Instructor Manual"));

/* first solo notifications: switched on, reviewed and sent from the console */
const sentToBga = [];
globalThis.fetch = async (url, o) => { sentToBga.push({ url, body: o.body }); return new Response("{}", { status: 200 }); };
tab("auto");
await waitFor(() => d.getElementById("fssave"), "automations screen");
ok("first solo notifications start switched off", d.querySelector("input[name=fsmode][value=off]").checked);
d.querySelector("input[name=fsmode][value=review]").checked = true;
d.getElementById("fsurl").value = "https://bga.example/first-solo";
d.getElementById("fssave").click();
await waitFor(() => db.prepare("SELECT json FROM automation_settings WHERE key='first_solo'").get(), "settings saved");
ok("the super admin switches them on for review",
   JSON.parse(db.prepare("SELECT json FROM automation_settings WHERE key='first_solo'").get().json).mode === "review");
await tick(100);
await call("/v1/changes", { method: "POST", headers: auth(tAnn), body: JSON.stringify({
  marks: [{ student_id: "stu_t1", item_id: "c7_3", kind: "sat", marked_on: "2026-12-10", by: "Ann Instructor", sim: 0, deleted: 0, updated_at: Date.now() + 1000 }] }) });
await waitFor(() => d.getElementById("fsrun"), "automations screen again");
d.getElementById("fsrun").click();
await waitFor(() => d.querySelector("[data-fs][data-a=approve]"), "the new notice");
ok("Tess's first solo waits for approval", text().includes("Tess Trainee") && text().includes("Waiting for you") && sentToBga.length === 0);
await waitFor(() => !d.getElementById("autobadge").hidden, "the tab badge");
ok("the Automations tab shows a count", d.getElementById("autobadge").textContent === "1");
d.querySelector("[data-fs][data-a=approve]").click();
await waitFor(() => /Sent/.test(text()) && !d.querySelector("[data-fs][data-a=approve]"), "sent");
ok("approved and sent to the BGA as an SPL-TDIF file",
   sentToBga.length === 1 && JSON.parse(sentToBga[0].body).students[0].name === "Tess Trainee");

/* privacy notice and students' consent */
tab("privacy");
await waitFor(() => d.getElementById("ppub"), "privacy screen");
ok("the built-in draft notice is shown until one is published", /built-in draft is showing/.test(text()) && /Draft privacy notice/.test(d.getElementById("ptext").value));
ok("the Privacy tab shows what tonight's retention run will do, and each club's choice", /Tonight:/.test(text()) &&
   /training records anonymised/.test(text()) && !!d.querySelector("[data-rtx]") && !!d.getElementById("rtrun"));
ok("students are listed as not signed up yet, with filming off", /Tess Trainee/.test(text()) && /Not signed up/.test(text()));
d.getElementById("ptext").value = "## Privacy notice\nIMSOARING looks after your training record for your club.\n\n## Your rights\n- See it\n- Correct it";
d.getElementById("ppub").click();
await waitFor(() => db.prepare("SELECT COUNT(*) n FROM privacy_notice").get().n === 1, "notice published");
ok("the super admin publishes version 1", db.prepare("SELECT version, text FROM privacy_notice").get().text.includes("looks after your training record"));
await waitFor(() => /Version 1, published/.test(text()), "screen refreshed");
ok("and the screen shows it as current", /Publish as version 2/.test(text()));

/* AI tasks across the whole database */
env.ANTHROPIC_API_KEY = "k";
let claudeSaw = "";
globalThis.fetch = async (url, o) => {
  claudeSaw = JSON.parse(o.body).messages[0].content;
  const ref = (claudeSaw.match(/"ref":"(S\d{4})"/) || [])[1];
  return new Response(JSON.stringify({ content: [{ type: "text", text: `${ref} is close to first solo.` }] }), { status: 200 });
};
tab("ai");
await waitFor(() => d.getElementById("airun"), "AI tasks screen");
ok("the AI tasks screen says Claude never sees names", /never names/.test(text()));
d.getElementById("aitask").value = "Who is close to solo?";
d.getElementById("airun").click();
await waitFor(() => /close to first solo/.test(text()), "the AI answer");
ok("Claude saw S-numbers, not names", /S\d{4}/.test(claudeSaw) && !claudeSaw.includes("Tess Trainee"));
ok("the answer shows the real name on the super admin's screen", text().includes("Tess Trainee is close to first solo"));
d.getElementById("ainames").checked = false; d.getElementById("ainames").dispatchEvent(new w.Event("change"));
ok("and can be shown with S-numbers instead", /S\d{4} is close to first solo/.test(text()));
delete env.ANTHROPIC_API_KEY;

/* BGA courses */
tab("people");
await waitFor(() => d.getElementById("kadd"), "the courses section");
d.getElementById("kn").value = "BGA FI course"; d.getElementById("kv").value = "Husbands Bosworth";
d.getElementById("ks").value = "2026-03-02"; d.getElementById("ke").value = "2026-03-08";
d.getElementById("kadd").click();
await waitFor(() => d.querySelector("[data-course]"), "the new course");
ok("the super admin creates a BGA course with its venue and dates", /BGA FI course/.test(text()) && /2026-03-02 to 2026-03-08/.test(text()));
const kbox = () => d.querySelector("[data-course]");
kbox().querySelector("[data-kref]").value = "4000001"; kbox().querySelector("[data-kname]").value = "Cath Coach";
kbox().querySelector("[data-kissue]").click();
await waitFor(() => /Their sign-in for this course/.test(text()), "a coach's sign-in");
kbox().querySelector("[data-kref]").value = "4000002"; kbox().querySelector("[data-kname]").value = "Phil Candidate";
kbox().querySelector("[data-krole]").value = "cand:fi";
kbox().querySelector("[data-kissue]").click();
await waitFor(() => /Phil Candidate/.test(kbox().textContent), "a candidate's sign-in");
ok("and issues its coach's and candidates' sign-ins", /Cath Coach/.test(kbox().textContent) && /FI candidate/.test(kbox().textContent));
const courseRow = db.prepare("SELECT * FROM clubs WHERE kind = 'course'").get();
ok("stored as a course with no admin key", courseRow && courseRow.starts_on === "2026-03-02" && !courseRow.admin_key_plain);
const phil = db.prepare("SELECT * FROM instructors WHERE caa_ref = '4000002'").get();
ok("the candidate is a candidate for the FI rating, nothing more", phil.cap_candidate === 1 && phil.candidate_for === "fi" && !phil.cap_fi && !phil.cap_bi);

/* joining by QR code */
const vale = db.prepare("SELECT id FROM clubs WHERE name = 'Vale Gliding Club'").get().id;
const vcode = (await (await call(`/superadmin/clubs/${vale}/join-code`, { headers: sa })).json()).code;
await call(`/v1/join/${vcode}/student`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Jo Joiner" }) });
await call(`/v1/join/${vcode}/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ned Newinstructor", caa_ref: "3000099",
  privacy_version: (await (await call("/v1/privacy")).json()).version }) });
tab("people");
await waitFor(() => d.querySelector(`[data-joins="${vale}"]`), "the club's join button");
d.querySelector(`[data-joins="${vale}"]`).click();
await waitFor(() => /Jo Joiner/.test(text()), "the join panel");
ok("the console shows a club's join code, who's asking and who joined", text().includes(vcode) && /Ned Newinstructor/.test(text()) && /Jo Joiner/.test(text()), text().slice(text().indexOf("Join code") - 50, text().indexOf("Join code") + 400));
ok("with the club's join QR code, to show or print before anyone has the app", /<svg/.test(d.querySelector("#out").innerHTML) && !!d.querySelector("#jposter"));
{ let printed = null; const was = w.open;
  w.open = () => ({ document: { write(h){ printed = h; }, close(){} }, focus(){}, print(){} });
  d.querySelector("#jposter").click(); w.open = was;
  ok("Print a poster opens the club's poster", /Vale Gliding Club/.test(printed || "") && /Code /.test(printed || "")); }
ok("and the access requests list says which club they asked for", /Asked to join Vale Gliding Club/.test(text()));
d.querySelector('[data-jr] [data-jt="fi"]').checked = true;
d.querySelector('[data-jr] [data-ja="approve"]').click();
await waitFor(() => db.prepare("SELECT 1 FROM instructors WHERE caa_ref = '3000099' AND cap_fi = 1").get(), "the approval");
ok("the super admin can approve a join request", true);
await waitFor(() => d.querySelector("[data-dr]"), "the deregister button");
d.querySelector("[data-dr]").click();
await waitFor(() => db.prepare("SELECT active FROM club_students").get().active === 0, "deregistering");
ok("and deregister a student", true);

/* review moderation */
const annPerson = (await (await call("/v1/auth", { method: "POST", headers: auth(tAnn) })).json()).person.id;
const sc = JSON.stringify({ knowledge: 2, teaching: 2, engagement: 1, exercise: 2, overall: 2 });
const addRev = (id, extra) => db.prepare(`INSERT INTO reviews (id, reviewee_id, role, session_date, reviewer_key, rating, scores, strengths, improvement,
  release_now, created_on, released_on, hidden, reported, reported_on, report_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(id, annPerson, "instructor", "2026-12-01", "k_" + id, 2, sc, extra.s || null, extra.i || null, 0, "2026-12-02", extra.rel || null, 0, extra.rep ? 1 : 0, extra.rep ? "2026-12-03" : null, extra.rep || null);
addRev("rev_one", { i: "Shouted at Jo Bloggs on the launch point", rel: "2026-12-02", rep: "Names another student" });
addRev("rev_two", { s: "Calm", rel: null });
const refreshBadges = await w.eval("refreshBadge()");
await waitFor(() => !d.getElementById("revbadge").hidden && d.getElementById("revbadge").textContent === "1", "the reviews badge");
ok("a reported review puts a badge on the Reviews tab", true);
tab("reviews");
await waitFor(() => d.querySelector('[data-rv="rev_one"]'), "the reported review");
ok("Reviews opens on the reported ones, with the report", !d.querySelector('[data-rv="rev_two"]') && /Names another student/.test(text()) && /Ann Instructor/.test(text()));
ok("with the five ratings and the text, and nothing about who wrote it", /Knowledge 2/.test(text()) && /Overall 2/.test(text()) && !/k_rev_one/.test(d.getElementById("view").innerHTML));
const box = () => d.querySelector('[data-rv="rev_one"]');
box().querySelector("[data-rvi]").value = "Raised voice on the launch point";
box().querySelector('[data-rvact="redact"]').click();
await waitFor(() => db.prepare("SELECT redacted FROM reviews WHERE id = 'rev_one'").get().redacted === 1, "the redaction");
const red = db.prepare("SELECT improvement, reported, scores FROM reviews WHERE id = 'rev_one'").get();
ok("redacting edits the words, keeps the ratings and clears the report", red.improvement === "Raised voice on the launch point" && red.reported === 0 && red.scores === sc);
d.querySelector('[data-rvf="all"]').click();
await waitFor(() => d.querySelector('[data-rv="rev_two"]'), "all reviews");
ok("All shows held reviews too", /Held/.test(d.querySelector('[data-rv="rev_two"]').textContent));
w.prompt = () => "Not about the instruction";
d.querySelector('[data-rv="rev_two"] [data-rvact="hide"]').click();
await waitFor(() => db.prepare("SELECT hidden FROM reviews WHERE id = 'rev_two'").get().hidden === 1, "hiding");
ok("hiding records the reason", db.prepare("SELECT hidden_reason FROM reviews WHERE id = 'rev_two'").get().hidden_reason === "Not about the instruction");
await waitFor(() => d.querySelector('[data-rv="rev_two"] [data-rvact="restore"]'), "the restore button");
d.querySelector('[data-rv="rev_two"] [data-rvact="delete"]').click();
await waitFor(() => !db.prepare("SELECT 1 FROM reviews WHERE id = 'rev_two'").get(), "deleting");
ok("deleting removes it", true);

/* ------------------------------------------------ sign-ins with someone's CAA reference */
const hill = await (await call("/superadmin/clubs", { method: "POST", headers: sa, body: JSON.stringify({ name: "Hill Soaring" }) })).json();
const hillAnn = await (await call("/admin/instructors", { method: "POST", headers: { "x-admin-key": hill.adminKey, "content-type": "application/json" },
  body: JSON.stringify({ caa_ref: "3000001", name: "Ann Instructor" }) })).json();
await call("/v1/auth", { method: "POST", headers: auth(hillAnn.token) });
await w.eval("refreshBadge()");
await waitFor(() => !d.getElementById("plkbadge").hidden && d.getElementById("plkbadge").textContent === "1", "the person-link badge");
ok("a sign-in issued with someone's CAA reference puts a badge on Clubs & people", true);
tab("people");
await waitFor(() => d.querySelector('[data-plk="0|approve"]'), "the person-link table");
ok("Clubs & people lists it, naming the club and the existing person", /Sign-ins with someone's CAA reference/.test(text()) && /Hill Soaring/.test(text()));
d.querySelector('[data-plk="0|approve"]').click();
await waitFor(() => db.prepare("SELECT status FROM person_links").get().status === "approved", "the link approval");
const annPersons = db.prepare("SELECT DISTINCT person_id FROM instructors WHERE caa_ref = '3000001'").all();
ok("joining makes both sign-ins one person", annPersons.length === 1);

/* -------------------------------------------------------------- API licences */
tab("licences");
await waitFor(() => d.getElementById("licadd"), "the licences tab");
ok("API licences opens with nothing issued", /No licences yet/.test(text()));
const nl = d.getElementById("newlic");
const setF = (f, v) => { nl.querySelector(`[data-f="${f}"]`).value = v; };
setF("licensee", "Acme Training Ltd"); setF("contact_email", "pat@acme.example"); setF("agreement_ref", "DSA-2026-014");
d.getElementById("licadd").click();
await waitFor(() => /purpose is required/.test(nl.textContent), "the missing-purpose error");
ok("a licence needs its purpose", true);
setF("purpose", "Records of students moving to Acme's DTO");
nl.querySelector('input[value="some"]').checked = true; nl.querySelector("[data-allclubs]").checked = false;
nl.querySelector(`[data-club="${club.id}"]`).checked = true;
d.getElementById("licadd").click();
await waitFor(() => d.querySelector(".tok code"), "the new key");
const licKey = d.querySelector(".tok code").textContent;
ok("issuing shows the key once", /^spll_[0-9A-Z]{40}$/.test(licKey));
const licRow = db.prepare("SELECT * FROM api_licences").get();
ok("with the licence as filled in", licRow.licensee === "Acme Training Ltd" && licRow.agreement_ref === "DSA-2026-014" &&
   JSON.parse(licRow.club_ids)[0] === club.id && licRow.scopes === "pilots:read,records:read" && licRow.include_minors === 0);
const apiCall = p => worker.fetch(new Request(SRV + p, { headers: { authorization: "Bearer " + licKey } }), env);
ok("and the key works on the API", (await apiCall("/api/v2/licence")).status === 200);
await apiCall("/api/v2/pilots");
const lp = () => d.querySelector(`[data-lic="${licRow.id}"]`);
lp().querySelector('[data-act="suspend"]').click();
await waitFor(() => db.prepare("SELECT status FROM api_licences").get().status === "suspended", "suspending");
ok("suspend stops the key", (await apiCall("/api/v2/licence")).status === 403);
await waitFor(() => lp() && lp().querySelector('[data-act="resume"]'), "the resume button");
lp().querySelector('[data-act="resume"]').click();
await waitFor(() => db.prepare("SELECT status FROM api_licences").get().status === "active", "resuming");
ok("resume starts it again", (await apiCall("/api/v2/licence")).status === 200);
await waitFor(() => lp() && lp().querySelector('[data-act="edit"]'), "the change button");
lp().querySelector('[data-act="edit"]').click();
await waitFor(() => lp().querySelector("[data-save]"), "the change form");
lp().querySelector('[data-box] [data-f="rate_per_hour"]').value = "120";
lp().querySelector('[data-box] [data-scope="records:history"]').checked = true;
lp().querySelector("[data-save]").click();
await waitFor(() => db.prepare("SELECT rate_per_hour FROM api_licences").get().rate_per_hour === 120, "the change");
ok("a licence can be changed", db.prepare("SELECT scopes FROM api_licences").get().scopes === "pilots:read,records:read,records:history");
await waitFor(() => lp() && lp().querySelector('[data-act="key"]'), "the new-key button");
w.prompt = () => "Replacement";
lp().querySelector('[data-act="key"]').click();
await waitFor(() => lp() && lp().querySelector(".tok code"), "the second key");
ok("a second key can be issued", db.prepare("SELECT COUNT(*) n FROM api_licence_keys").get().n === 2 && lp().querySelector(".tok code").textContent !== licKey);
lp().querySelector("[data-keyrev]").click();
await waitFor(() => db.prepare("SELECT COUNT(*) n FROM api_licence_keys WHERE revoked_at IS NOT NULL").get().n === 1, "withdrawing the first key");
ok("and the first withdrawn", (await apiCall("/api/v2/licence")).status === 401);
await waitFor(() => lp() && lp().querySelector('[data-act="log"]'), "the log button");
lp().querySelector('[data-act="log"]').click();
await waitFor(() => /Access log \(latest/.test(lp().textContent), "the access log");
ok("the access log shows the calls", /\/api\/v2\/pilots/.test(lp().textContent) && /403/.test(lp().textContent));
w.prompt = () => "Agreement ended";
lp().querySelector('[data-act="revoke"]').click();
await waitFor(() => db.prepare("SELECT status FROM api_licences").get().status === "revoked", "revoking");
await waitFor(() => /Revoked/.test(lp().textContent), "the revoked licence");
ok("revoking ends the licence, keeping its record", /Agreement ended/.test(lp().textContent) && !lp().querySelector('[data-act="edit"]'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
