/* manual-core — shared by the IMSOARING super-admin app (in the browser) and
 * its tests (in Node). No DOM, no network: everything here is a pure function
 * of the content it is given, plus a JSZip constructor passed in for the two
 * functions that read or write a .docx.
 *
 * The one idea everything else rests on is the ROW: the manual flattened into
 * an ordered list of {id, type, role, text} — exactly the rows of the Word
 * tables. Word export, Word import, comparing two versions and merging a new
 * BGA edition all work on rows, and rows convert back into the nested
 * sections/blocks/points shape the mobile device app reads.
 */
const ManualCore = (() => {
  "use strict";

  /* ------------------------------------------------------------- constants */
  const ROLE_ORDER = ["intro", "theory", "brief", "tem", "demo", "attempt", "debrief", "faults"];
  const ROLE_LABEL = {
    intro: "Notes — Introduction", theory: "Notes — Theory", brief: "Brief",
    tem: "TEM", demo: "Demo", attempt: "Attempt", debrief: "Debrief",
    faults: "Debrief — Common difficulties",
  };
  const TYPE_LABEL = {
    title: "Lesson title", heading: "Heading", subheading: "Sub-heading",
    paragraph: "Paragraph", bullet: "Bullet",
  };
  const BOXES = ["brief", "taught", "attempt", "sat"];
  const BOX_COL = { brief: "B", taught: "T", attempt: "A", sat: "S" };

  /* ----------------------------------------------------------------- utils */
  const norm = s => String(s == null ? "" : s).replace(/\r\n?/g, "\n")
    .split("\n").map(l => l.replace(/[ \t ]+/g, " ").trim()).join("\n").trim();

  /** FNV-1a, 32 bit, as 8 hex digits — for ids this library has to invent. */
  function fnv(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, "0");
  }
  function randomId(sid) {
    let r = "";
    const a = "0123456789abcdefghjkmnpqrstvwxyz";
    for (let i = 0; i < 8; i++) r += a[Math.floor(Math.random() * a.length)];
    return `${sid}.n${r}`;
  }
  const sections = content => content.lessons.concat(content.reference);
  const clone = o => JSON.parse(JSON.stringify(o));

  /* ------------------------------------------------------ content <-> rows */
  /** One lesson (or reference chapter) as rows. Headless continuation blocks
   *  fold into the block before them, and a sub-section whose parent heading
   *  never made it into the extraction gets that heading back as a row of its
   *  own — so toRows(fromRows(rows)) is always rows again. */
  function lessonToRows(l) {
    const rows = [{ id: l.ti || `${l.id}.title`, type: "title", role: null, text: l.name }];
    const used = new Set(rows.map(r => r.id));
    const uniq = id => { let k = id, n = 2; while (used.has(k)) k = `${id}-${n++}`; used.add(k); return k; };
    const roles = ROLE_ORDER.concat(Object.keys(l.sections || {}).filter(r => !ROLE_ORDER.includes(r)));
    for (const role of roles) {
      let parentText = null;
      for (const b of (l.sections || {})[role] || []) {
        if (b.h) {
          if (b.sub) {
            if (b.of && b.of !== parentText) {
              rows.push({ id: uniq(b.oi || `${l.id}.g${fnv(role + "\u0000" + b.of)}`),
                          type: "heading", role, text: b.of });
              parentText = b.of;
            }
            rows.push({ id: uniq(b.hi || `${l.id}.g${fnv(role + "\u0001" + b.h)}`),
                        type: "subheading", role, text: b.h });
          } else {
            rows.push({ id: uniq(b.hi || `${l.id}.g${fnv(role + "\u0000" + b.h)}`),
                        type: "heading", role, text: b.h });
            parentText = b.h;
          }
        }
        for (const p of b.p || []) {
          rows.push({ id: uniq(p.i || `${l.id}.g${fnv(role + "\u0002" + p.t)}`),
                      type: p.b ? "bullet" : "paragraph", role, text: p.t });
        }
      }
    }
    return rows;
  }

  /** Rows back into a lesson, keeping everything rows don't carry (ref,
   *  pages, patter, reference cards) from `base`. */
  function rowsToLesson(rows, base) {
    const l = clone(base);
    const title = rows.find(r => r.type === "title");
    if (title) { l.name = title.text; l.ti = title.id; }
    l.sections = {};
    const cur = {}, parent = {};
    for (const r of rows) {
      if (r.type === "title" || !r.role) continue;
      const list = l.sections[r.role] = l.sections[r.role] || [];
      if (r.type === "heading") {
        const b = { h: r.text, hi: r.id, of: r.text, sub: 0, p: [] };
        list.push(b); cur[r.role] = b; parent[r.role] = b;
      } else if (r.type === "subheading") {
        const par = parent[r.role];
        const b = { h: r.text, hi: r.id, of: par ? par.h : r.text, sub: 1, p: [] };
        if (par) b.oi = par.hi;
        list.push(b); cur[r.role] = b;
      } else {
        let b = cur[r.role];
        if (!b) { b = { h: null, of: ROLE_LABEL[r.role] || r.role, sub: 0, p: [] }; list.push(b); cur[r.role] = b; }
        b.p.push({ t: r.text, b: r.type === "bullet", i: r.id });
      }
    }
    return l;
  }

  /** Card as rows: one per group and one per line, with box and show flags. */
  function cardToRows(card) {
    const rows = [];
    for (const g of card) {
      rows.push({ id: g.id, type: "group", text: g.title, show: !g.hidden });
      for (const it of g.items) {
        const kinds = it.kind === "milestone" ? ["sat"] : BOXES;
        const nob = new Set(it.nobox || []);
        rows.push({ id: it.id, type: "item", text: it.t, show: !it.hidden,
                    boxes: Object.fromEntries(BOXES.map(k => [k, kinds.includes(k) ? !nob.has(k) : null])) });
      }
    }
    return rows;
  }
  function rowsToCard(rows, baseCard) {
    const byId = new Map(rows.map(r => [r.id, r]));
    return clone(baseCard).map(g => {
      const gr = byId.get(g.id);
      if (gr) { g.title = gr.text; if (gr.show) delete g.hidden; else g.hidden = 1; }
      g.items = g.items.map(it => {
        const r = byId.get(it.id);
        if (!r) return it;
        it.t = r.text;
        if (r.show) delete it.hidden; else it.hidden = 1;
        const nob = BOXES.filter(k => r.boxes && r.boxes[k] === false);
        if (nob.length) it.nobox = nob; else delete it.nobox;
        return it;
      });
      return g;
    });
  }

  function contentToRows(content) {
    return {
      lessons: Object.fromEntries(sections(content).map(l => [l.id, lessonToRows(l)])),
      card: cardToRows(content.card),
    };
  }
  function rowsToContent(rowsDoc, base) {
    const out = clone(base);
    const rebuild = l => rowsDoc.lessons[l.id] ? rowsToLesson(rowsDoc.lessons[l.id], l) : l;
    out.lessons = base.lessons.map(rebuild);
    out.reference = base.reference.map(rebuild);
    out.card = rowsToCard(rowsDoc.card, base.card);
    return out;
  }

  /** Normalise content to exactly what rows can express, so a fresh master
   *  and a round-tripped one compare equal. */
  const normalise = content => rowsToContent(contentToRows(content), content);

  /* ------------------------------------------------------------- comparing */
  /** Longest common subsequence of two id lists, as a Set of ids kept in order. */
  function lcsIds(a, b) {
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const keep = new Set();
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { keep.add(a[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
    }
    return keep;
  }

  /** Every difference between `before` and `after` (both rows docs), as a flat
   *  list of changes a person can tick or untick. Each has a stable `key`. */
  function compare(before, after, labels) {
    const changes = [];
    const lessonName = sid => (labels && labels[sid]) || sid;
    for (const sid of Object.keys(before.lessons)) {
      const a = before.lessons[sid], b = after.lessons[sid];
      if (!b) { changes.push({ key: `${sid}:missing`, kind: "missing-lesson", sid, label: lessonName(sid) }); continue; }
      const am = new Map(a.map(r => [r.id, r])), bm = new Map(b.map(r => [r.id, r]));
      const keep = lcsIds(a.map(r => r.id).filter(id => bm.has(id)), b.map(r => r.id).filter(id => am.has(id)));
      b.forEach((r, idx) => {
        const o = am.get(r.id);
        if (!o) {
          const prev = b.slice(0, idx).reverse().find(x => am.has(x.id));
          changes.push({ key: `${sid}:add:${r.id}`, kind: "added", sid, id: r.id, row: r,
                         after: prev ? prev.id : null, label: lessonName(sid) });
          return;
        }
        if (norm(o.text) !== norm(r.text))
          changes.push({ key: `${sid}:text:${r.id}`, kind: "text", sid, id: r.id, type: r.type,
                         before: o.text, after: r.text, label: lessonName(sid) });
        if (o.type !== r.type)
          changes.push({ key: `${sid}:type:${r.id}`, kind: "type", sid, id: r.id,
                         before: o.type, after: r.type, text: r.text, label: lessonName(sid) });
        if (o.role !== r.role || !keep.has(r.id))
          changes.push({ key: `${sid}:move:${r.id}`, kind: "moved", sid, id: r.id, text: r.text,
                         fromRole: o.role, toRole: r.role, label: lessonName(sid) });
      });
      a.forEach(r => {
        if (!bm.has(r.id))
          changes.push({ key: `${sid}:del:${r.id}`, kind: "deleted", sid, id: r.id, row: r, label: lessonName(sid) });
      });
    }
    const ac = new Map(before.card.map(r => [r.id, r])), bc = new Map(after.card.map(r => [r.id, r]));
    for (const r of after.card) {
      const o = ac.get(r.id);
      if (!o) continue;   // card lines can't be added — see parseDocx
      if (norm(o.text) !== norm(r.text))
        changes.push({ key: `card:text:${r.id}`, kind: "card-text", id: r.id, before: o.text, after: r.text });
      if (o.show !== r.show)
        changes.push({ key: `card:show:${r.id}`, kind: "card-show", id: r.id, text: r.text, show: r.show });
      if (r.type === "item") for (const k of BOXES) {
        if (o.boxes[k] !== null && o.boxes[k] !== r.boxes[k])
          changes.push({ key: `card:box:${r.id}:${k}`, kind: "card-box", id: r.id, box: k,
                         text: r.text, shown: r.boxes[k] });
      }
    }
    for (const r of before.card) if (!bc.has(r.id))
      changes.push({ key: `card:missing:${r.id}`, kind: "card-missing", id: r.id, text: r.text });
    return changes;
  }

  /** Apply the ticked subset of compare()'s changes to `before`, giving the
   *  rows doc to publish. Unticked changes keep the `before` version of that
   *  row; an unticked deletion puts the row back where it was. */
  function applyChanges(before, after, changes, accepted) {
    const ok = c => accepted.has(c.key);
    const by = (kind, sid) => new Map(changes.filter(c => c.kind === kind && c.sid === sid).map(c => [c.id, c]));
    const out = { lessons: {}, card: [] };
    for (const sid of Object.keys(before.lessons)) {
      const a = before.lessons[sid], b = after.lessons[sid];
      if (!b) { out.lessons[sid] = a.map(r => ({ ...r })); continue; }
      const am = new Map(a.map(r => [r.id, r]));
      const text = by("text", sid), type = by("type", sid), move = by("moved", sid),
            add = by("added", sid), del = by("deleted", sid);
      let rows = [];
      for (const r of b) {
        if (add.has(r.id)) { if (ok(add.get(r.id))) rows.push({ ...r }); continue; }
        const o = am.get(r.id);
        const m = move.get(r.id);
        if (m && !ok(m)) continue;          // re-inserted at its old place below
        rows.push({
          id: r.id,
          type: type.has(r.id) && !ok(type.get(r.id)) ? o.type : r.type,
          role: r.role,
          text: text.has(r.id) && !ok(text.get(r.id)) ? o.text : r.text,
        });
      }
      /* Rows to put back exactly where `before` had them: refused deletions
         and refused moves. Each goes after the nearest earlier `before` row
         that made it into the result. */
      const restore = a.filter(r => (del.has(r.id) && !ok(del.get(r.id))) ||
                                    (move.has(r.id) && !ok(move.get(r.id))));
      for (const r of restore) {
        const idx = a.indexOf(r);
        const present = new Set(rows.map(x => x.id));
        const prev = a.slice(0, idx).reverse().find(x => present.has(x.id));
        const at = prev ? rows.findIndex(x => x.id === prev.id) + 1 : 0;
        const keepText = text.has(r.id) && ok(text.get(r.id)) ? text.get(r.id).after : r.text;
        rows.splice(at, 0, { ...r, text: keepText });
      }
      out.lessons[sid] = rows;
    }
    const cmap = new Map(changes.filter(c => c.kind.startsWith("card-")).map(c => [c.key, c]));
    const bc = new Map(after.card.map(r => [r.id, r]));
    for (const o of before.card) {
      const r = bc.get(o.id) || o;
      const take = (key, mine, theirs) => cmap.has(key) && ok(cmap.get(key)) ? theirs : mine;
      const row = { ...o, text: take(`card:text:${o.id}`, o.text, r.text),
                    show: take(`card:show:${o.id}`, o.show, r.show) };
      if (o.type === "item") {
        row.boxes = { ...o.boxes };
        for (const k of BOXES) row.boxes[k] = take(`card:box:${o.id}:${k}`, o.boxes[k], r.boxes[k]);
      }
      out.card.push(row);
    }
    return out;
  }

  /** Give a fresh id to every row the person added by hand (blank ID cell). */
  function assignNewIds(rowsDoc) {
    const seen = new Set();
    for (const [sid, rows] of Object.entries(rowsDoc.lessons)) {
      for (const r of rows) {
        if (!r.id || seen.has(r.id)) r.id = randomId(sid);
        seen.add(r.id);
      }
    }
    return rowsDoc;
  }

  /** A one-line-per-lesson summary of what a change list touches, for the
   *  release note mobile devices see. */
  function summarise(changes, labels) {
    const per = new Map();
    for (const c of changes) {
      const k = c.sid ? (labels && labels[c.sid]) || c.sid : "Record card";
      per.set(k, (per.get(k) || 0) + 1);
    }
    return [...per].map(([where, n]) => ({ where, n }));
  }

  /* ------------------------------------------------------------- docx out */
  const X = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const PAGE_W = 11906, PAGE_H = 16838, MARGIN = 1020, BODY_W = PAGE_W - 2 * MARGIN;
  const LESSON_COLS = [1250, 1450, BODY_W - 2700];
  const CARD_COLS = [900, BODY_W - 900 - 4 * 600 - 800, 600, 600, 600, 600, 800];

  function run(text, o = {}) {
    const rpr = [o.bold ? "<w:b/>" : "", o.italic ? "<w:i/>" : "",
                 o.color ? `<w:color w:val="${o.color}"/>` : "",
                 o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ""].join("");
    return String(text).split("\n").map((line, i) =>
      `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${X(line)}</w:t></w:r>`
    ).join("");
  }
  function para(text, o = {}) {
    const ppr = [o.style ? `<w:pStyle w:val="${o.style}"/>` : "",
                 o.pageBreak ? "<w:pageBreakBefore/>" : "",
                 o.after != null ? `<w:spacing w:before="0" w:after="${o.after}"/>` : ""].join("");
    return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${text === "" ? "" : run(text, o)}</w:p>`;
  }
  /** A table cell whose text may hold line breaks — each line becomes its own
   *  paragraph, which is also what Word does when someone presses Return. */
  function cell(text, w, o = {}) {
    const shade = o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : "";
    const span = o.span ? `<w:gridSpan w:val="${o.span}"/>` : "";
    const lines = String(text == null ? "" : text).split("\n");
    return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}${shade}</w:tcPr>` +
      lines.map(l => para(l, { ...o, after: 40 })).join("") + `</w:tc>`;
  }
  function table(cols, rowsXml) {
    const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${cols.reduce((a, b) => a + b, 0)}" w:type="dxa"/>` +
      `<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
      `<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid>${cols.map(c => `<w:gridCol w:w="${c}"/>`).join("")}</w:tblGrid>${rowsXml}</w:tbl>`;
  }
  const tr = (cells, o = {}) => `<w:tr><w:trPr>${o.header ? '<w:tblHeader/>' : ""}<w:cantSplit/></w:trPr>${cells}</w:tr>`;
  const HEAD = { fill: "1F3A5F", color: "FFFFFF", bold: true, size: 18 };
  const ID_CELL = { color: "8C8C8C", size: 14 };
  const EDITED = "FFF2CC", BAND = "D9E2EC";

  /** The master as a .docx (Blob in the browser, Uint8Array in Node).
   *  `baseline` (the BGA edition as extracted) is optional: rows that differ
   *  from it are shaded, so a reader can see where the club has departed
   *  from the published manual. */
  async function buildDocx(JSZip, content, o = {}) {
    const rows = contentToRows(content);
    const base = o.baseline ? contentToRows(o.baseline) : null;
    const baseText = new Map();
    if (base) {
      Object.values(base.lessons).forEach(rs => rs.forEach(r => baseText.set(r.id, norm(r.text) + "\u0000" + r.type)));
      base.card.forEach(r => baseText.set(r.id, norm(r.text) + "\u0000" + r.show + JSON.stringify(r.boxes || {})));
    }
    const differs = r => base && baseText.get(r.id) !== (r.boxes !== undefined || r.type === "group"
      ? norm(r.text) + "\u0000" + r.show + JSON.stringify(r.boxes || {})
      : norm(r.text) + "\u0000" + r.type);

    let body = "";
    body += para("IMSOARING SPLTrack — Instructor Manual (club master)", { style: "Title" });
    body += para(`Version ${o.version || "?"}${o.date ? " · exported " + o.date : ""}. ` +
                 `${content.meta && content.meta.manual ? content.meta.manual + ". " : ""}` +
                 `${content.meta && content.meta.note ? content.meta.note : ""}`, { italic: true });
    body += para("How to edit this document", { style: "Heading2" });
    [
      "Change wording in the Text column. Press Return inside a cell for a new line.",
      "Change the Type column to switch a row between Paragraph and Bullet, or Heading and Sub-heading.",
      "Never change the grey ID column — it is how each row finds its way back.",
      "To add a row: insert a table row, leave its ID blank, and fill in Type and Text.",
      "To remove a row: delete the table row. Rows can also be moved up or down.",
      o.includeCard ? "Record card: set B, T, A or S to Y to show that box on a line, or clear it to hide the box. Show = N removes the line (or whole section) from the card." : "",
      "Track Changes is fine — changes are read as if accepted.",
      base ? "Shaded rows differ from the BGA manual as published." : "",
    ].filter(Boolean).forEach(t => { body += para("• " + t); });

    const lessonTable = l => {
      const rs = rows.lessons[l.id];
      let x = tr(["ID", "Type", "Text"].map((h, i) => cell(h, LESSON_COLS[i], HEAD)).join(""), { header: true });
      let role = undefined;
      for (const r of rs) {
        if (r.role !== role && r.role) {
          role = r.role;
          x += tr(cell((ROLE_LABEL[role] || role).toUpperCase(), BODY_W, { span: 3, fill: BAND, bold: true, size: 18 }));
        }
        const head = r.type === "title" || r.type === "heading" || r.type === "subheading";
        const fill = differs(r) ? EDITED : undefined;
        x += tr(cell(r.id, LESSON_COLS[0], ID_CELL) +
                cell(TYPE_LABEL[r.type], LESSON_COLS[1], { size: 18, bold: head, fill }) +
                cell(r.text, LESSON_COLS[2], { size: 20, bold: head, fill }));
      }
      return table(LESSON_COLS, x);
    };
    content.lessons.forEach(l => {
      body += para(`Exercise ${l.ref} — ${l.name}`, { style: "Heading1", pageBreak: true });
      body += lessonTable(l);
    });
    content.reference.forEach(l => {
      body += para(`Section ${l.ref} — ${l.name}`, { style: "Heading1", pageBreak: true });
      body += lessonTable(l);
    });

    if (o.includeCard) {
    body += para("SPL record card", { style: "Heading1", pageBreak: true });
    body += para("Y = box shown on this line, blank = box hidden. Show = N removes the line or section. A dash means that box never applies to this line.", { italic: true });
    let cx = tr(["ID", "Line", "B", "T", "A", "S", "Show"].map((h, i) => cell(h, CARD_COLS[i], HEAD)).join(""), { header: true });
    for (const r of rows.card) {
      const fill = differs(r) ? EDITED : undefined;
      if (r.type === "group") {
        cx += tr(cell(r.id, CARD_COLS[0], ID_CELL) +
                 cell(r.text, CARD_COLS[1], { bold: true, size: 18, fill: fill || BAND }) +
                 BOXES.map((k, i) => cell("", CARD_COLS[2 + i], { fill: fill || BAND })).join("") +
                 cell(r.show ? "Y" : "N", CARD_COLS[6], { size: 18, fill: fill || BAND }));
      } else {
        cx += tr(cell(r.id, CARD_COLS[0], ID_CELL) + cell(r.text, CARD_COLS[1], { size: 18, fill }) +
                 BOXES.map((k, i) => cell(r.boxes[k] === null ? "–" : r.boxes[k] ? "Y" : "",
                                          CARD_COLS[2 + i], { size: 18, fill })).join("") +
                 cell(r.show ? "Y" : "N", CARD_COLS[6], { size: 18, fill }));
      }
    }
    body += table(CARD_COLS, cx);
    }

    return packDocx(JSZip, body, o);
  }

  /** Wrap a document body as a .docx: styles, A4 page, and the master version
   *  number as a custom property so an import knows what it was made from. */
  function packDocx(JSZip, body, o) {
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}
<w:sectPr><w:pgSz w:w="${PAGE_W}" w:h="${PAGE_H}"/><w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;

    const font = `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/>`;
    const hstyle = (id, name, size, lvl) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/>${lvl != null ? `<w:outlineLvl w:val="${lvl}"/>` : ""}</w:pPr><w:rPr>${font}<w:b/><w:color w:val="1F3A5F"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${hstyle("Title", "Title", 40, null)}${hstyle("Heading1", "heading 1", 30, 0)}${hstyle("Heading2", "heading 2", 24, 1)}
</w:styles>`;
    const custom = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="imsoaring-manual-version"><vt:lpwstr>${X(o.version || "")}</vt:lpwstr></property></Properties>`;

    const zip = new JSZip();
    zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>`);
    zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>`);
    zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
    zip.file("word/document.xml", doc);
    zip.file("word/styles.xml", styles);
    zip.file("docProps/custom.xml", custom);
    return zip.generateAsync({ type: o.type || "uint8array", compression: "DEFLATE",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    }

  /* -------------------------------------------------------------- docx in */
  /* A deliberately small XML reader — only what's needed to walk tables,
     rows, cells and the text inside them. Works the same in Node and the
     browser, so the import is tested exactly as it runs. */
  function parseXml(xml) {
    const root = { name: "#root", children: [] };
    const stack = [root];
    const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g;
    let m;
    while ((m = re.exec(xml))) {
      const top = stack[stack.length - 1];
      if (m[6] !== undefined) { top.children.push({ text: m[6] }); continue; }
      if (m[5] !== undefined) { top.children.push({ text: m[5], raw: true }); continue; }
      if (!m[2]) continue;
      if (m[1]) { stack.pop(); continue; }
      const attrs = {};
      (m[3] || "").replace(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (_, k, __, a, b) => { attrs[k] = a !== undefined ? a : b; });
      const node = { name: m[2], attrs, children: [] };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    }
    return root;
  }
  const unesc = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
  const kids = (n, name) => (n.children || []).filter(c => c.name === name);
  /** Text of one paragraph, reading tracked insertions as accepted and
   *  ignoring tracked deletions. */
  function paraText(p) {
    let out = "";
    const walk = n => {
      for (const c of n.children || []) {
        if (c.name === "w:del" || c.name === "w:delText" || c.name === "w:pPr" || c.name === "w:rPr") continue;
        if (c.name === "w:t") out += unesc((c.children || []).map(t => t.text || "").join(""));
        else if (c.name === "w:tab") out += "\t";
        else if (c.name === "w:br" || c.name === "w:cr") out += "\n";
        else if (c.name) walk(c);
      }
    };
    walk(p);
    return out;
  }
  const cellText = tc => kids(tc, "w:p").map(paraText).join("\n").replace(/ /g, " ").trim();
  function findAll(n, name, out = []) {
    for (const c of n.children || []) { if (c.name === name) out.push(c); else if (c.name && c.name !== "w:tbl") findAll(c, name, out); }
    return out;
  }
  /** A paragraph deleted with Track Changes on leaves an empty one behind. */
  const deletedRow = tr => {
    const trPr = kids(tr, "w:trPr")[0];
    return !!(trPr && kids(trPr, "w:del").length);
  };

  const TYPE_FROM = Object.fromEntries(Object.entries(TYPE_LABEL).map(([k, v]) => [v.toLowerCase(), k]));
  Object.assign(TYPE_FROM, { "subheading": "subheading", "sub heading": "subheading", "title": "title",
    "para": "paragraph", "text": "paragraph", "bullet point": "bullet", "lesson": "title" });
  const ROLE_FROM = Object.fromEntries(Object.entries(ROLE_LABEL).map(([k, v]) => [v.toLowerCase(), k]));
  ROLE_ORDER.forEach(k => { ROLE_FROM[k] = k; });
  const yes = s => /^(y|yes|✓|x|1|true)$/i.test(String(s).trim());

  /** Read an edited master back into a rows doc. `master` (current content)
   *  supplies which section each table belongs to and the card's structure;
   *  anything that can't be read safely goes into `problems` rather than
   *  being guessed at. */
  async function parseDocx(JSZip, data, master) {
    const zip = await JSZip.loadAsync(data);
    const docFile = zip.file("word/document.xml");
    if (!docFile) throw new Error("That file isn't a Word document (no word/document.xml).");
    const xml = await docFile.async("string");
    let version = null;
    const cp = zip.file("docProps/custom.xml");
    if (cp) { const m = /name="imsoaring-manual-version"[\s\S]*?<vt:lpwstr>([^<]*)</.exec(await cp.async("string")); if (m) version = m[1]; }

    const body = findAll(parseXml(xml), "w:body")[0];
    const tables = findAll(body, "w:tbl");
    const masterRows = contentToRows(master);
    const known = new Set(Object.keys(masterRows.lessons));
    const out = { lessons: {}, card: [], version, problems: [] };
    const cardIds = new Set(masterRows.card.map(r => r.id));
    let sawCard = false;

    for (const tbl of tables) {
      const trs = kids(tbl, "w:tr").filter(t => !deletedRow(t));
      if (!trs.length) continue;
      const head = kids(trs[0], "w:tc").map(cellText).map(s => s.toLowerCase());
      if (head[0] === "id" && head[1] === "type" && head[2] === "text") {
        let sid = null, role = null;
        const rows = [];
        trs.slice(1).forEach((t, n) => {
          const cs = kids(t, "w:tc");
          if (cs.length === 1) {
            const label = cellText(cs[0]).toLowerCase();
            role = ROLE_FROM[label] || ROLE_FROM[label.replace(/\s+/g, " ")] || null;
            if (!role) out.problems.push({ where: sid || "?", msg: `Unrecognised section band “${cellText(cs[0])}” — its rows were read under the previous band.` });
            return;
          }
          if (cs.length < 3) return;
          const id = cellText(cs[0]).replace(/\s+/g, "");
          const typeText = cellText(cs[1]).toLowerCase();
          const text = cellText(cs[2]);
          const type = TYPE_FROM[typeText];
          if (!id && !text) return;                     // an empty row someone inserted and left
          if (!type) { out.problems.push({ where: sid || id, msg: `Row ${n + 2}: unknown Type “${cellText(cs[1])}” — row skipped.` }); return; }
          if (type === "title") {
            const s = id.replace(/\.title$/, "");
            if (!known.has(s)) { out.problems.push({ where: id, msg: "A table whose title row ID matches no lesson — table skipped." }); sid = "#skip"; return; }
            sid = s;
          }
          if (!sid) { out.problems.push({ where: "?", msg: "A table without its Lesson title row — table skipped." }); sid = "#skip"; return; }
          if (sid === "#skip") return;
          if (type !== "title" && !role) { out.problems.push({ where: sid, msg: `Row ${n + 2} sits above any section band — skipped.` }); return; }
          if (!text) { out.problems.push({ where: sid, msg: `Row ${id || n + 2} has no text and was left out — delete the row instead if that was meant.` }); return; }
          if (id && !id.startsWith(sid + ".")) { out.problems.push({ where: sid, msg: `ID ${id} belongs to another lesson — read as a new row.` }); }
          rows.push({ id: id && id.startsWith(sid + ".") ? id : "", type, role: type === "title" ? null : role, text });
        });
        if (sid && sid !== "#skip") {
          if (out.lessons[sid]) out.problems.push({ where: sid, msg: "Appears twice — the second table was ignored." });
          else out.lessons[sid] = rows;
        }
      } else if (head[0] === "id" && head[1] === "line") {
        sawCard = true;
        const mc = new Map(masterRows.card.map(r => [r.id, r]));
        trs.slice(1).forEach(t => {
          const cs = kids(t, "w:tc").map(cellText);
          if (cs.length < 7) return;
          const id = cs[0].replace(/\s+/g, "");
          const base = mc.get(id);
          if (!base) { if (id || cs[1]) out.problems.push({ where: "Record card", msg: `Line “${cs[1] || id}” isn't on the card — card lines can't be added here, so it was ignored.` }); return; }
          const row = { id, type: base.type, text: cs[1], show: !/^n(o)?$/i.test(cs[6]) };
          if (base.type === "item") {
            row.boxes = {};
            BOXES.forEach((k, i) => { row.boxes[k] = base.boxes[k] === null ? null : yes(cs[2 + i]); });
          }
          if (!row.text) { row.text = base.text; out.problems.push({ where: "Record card", msg: `Line ${id} was left blank — its wording was kept.` }); }
          out.card.push(row);
        });
        for (const id of cardIds) if (!out.card.some(r => r.id === id)) {
          out.problems.push({ where: "Record card", msg: `Line ${id} was deleted from the table — kept as it was. Set Show = N to remove a line.` });
          out.card.push({ ...mc.get(id) });
        }
      }
    }
    for (const sid of known) if (!out.lessons[sid]) {
      out.problems.push({ where: sid, msg: "Not found in the file — left unchanged." });
    }
    /* The record card has its own Word document now; a manual file without
       a card table leaves the card exactly as it is. */
    if (!sawCard) out.card = masterRows.card.map(r => ({ ...r }));
    /* Order the card as the master has it, whatever order the table was in. */
    const order = new Map(masterRows.card.map((r, i) => [r.id, i]));
    out.card.sort((a, b) => order.get(a.id) - order.get(b.id));
    return out;
  }

  /** Lessons missing from an import should compare as unchanged, not deleted. */
  function fillMissing(imported, masterRowsDoc) {
    for (const [sid, rows] of Object.entries(masterRowsDoc.lessons))
      if (!imported.lessons[sid]) imported.lessons[sid] = rows.map(r => ({ ...r }));
    return imported;
  }

  /* ------------------------------------------------------- folding edits */
  /** Bake signed-off mobile device edits into content. `edits` are server rows
   *  {id, text, bullet, deleted}; `hidden` are card_hidden rows. Returns the
   *  new content and the ids that matched nothing (so they can be shown). */
  function foldEdits(content, edits, hidden) {
    const rows = contentToRows(content);
    const unmatched = [];
    const all = new Map();
    Object.values(rows.lessons).forEach(rs => rs.forEach(r => all.set(r.id, r)));
    rows.card.forEach(r => all.set(r.id, r));
    for (const e of edits || []) {
      if (e.deleted) continue;
      const r = all.get(e.id);
      if (!r) { unmatched.push(e.id); continue; }
      if (typeof e.text === "string" && e.text.trim()) r.text = e.text.trim();
      if (e.bullet === 0 || e.bullet === 1) {
        if (r.type === "paragraph" || r.type === "bullet") r.type = e.bullet ? "bullet" : "paragraph";
      }
    }
    const cmap = new Map(rows.card.map(r => [r.id, r]));
    for (const h of hidden || []) {
      if (h.kind === "boxes") {
        const m = /^(.*)#(brief|taught|attempt|sat)!boxes$/.exec(h.id);
        const r = m && cmap.get(m[1]);
        if (!r || !r.boxes || r.boxes[m[2]] === null) { unmatched.push(h.id); continue; }
        r.boxes[m[2]] = !h.hidden;
      } else {
        const r = cmap.get(h.id);
        if (!r) { unmatched.push(h.id); continue; }
        r.show = !h.hidden;
      }
    }
    return { content: rowsToContent(rows, content), unmatched };
  }

  /* ------------------------------------------------- three-way (BGA edition) */
  /** Align rows of the old and new BGA editions of one lesson by their text.
   *  Rows with identical text (and type) pair up as unchanged; between those
   *  anchors, rows are paired in order as "changed" when they are similar
   *  enough, otherwise counted as deleted or inserted. */
  function similarity(a, b) {
    const wa = norm(a).toLowerCase().split(/\W+/).filter(Boolean), wb = norm(b).toLowerCase().split(/\W+/).filter(Boolean);
    if (!wa.length || !wb.length) return 0;
    const sb = new Map(); wb.forEach(w => sb.set(w, (sb.get(w) || 0) + 1));
    let common = 0;
    wa.forEach(w => { const n = sb.get(w); if (n) { common++; sb.set(w, n - 1); } });
    return (2 * common) / (wa.length + wb.length);
  }
  function alignRows(oldRows, newRows) {
    const key = r => r.type + "\u0000" + norm(r.text);
    const ok = oldRows.map(key), nk = newRows.map(key);
    const n = ok.length, m = nk.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i][j] = ok[i] === nk[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const pairs = [];
    let i = 0, j = 0;
    const gapO = [], gapN = [];
    const flush = () => {
      /* Pair up the rows between two anchors greedily by similarity. */
      const usedN = new Set();
      const res = [];
      for (const oi of gapO) {
        let best = -1, bs = 0.45;
        for (const nj of gapN) if (!usedN.has(nj)) {
          const s = similarity(oldRows[oi].text, newRows[nj].text);
          if (s > bs) { bs = s; best = nj; }
        }
        if (best >= 0) { usedN.add(best); res.push({ o: oi, n: best, kind: "changed" }); }
        else res.push({ o: oi, n: null, kind: "deleted" });
      }
      for (const nj of gapN) if (!usedN.has(nj)) res.push({ o: null, n: nj, kind: "inserted" });
      res.sort((a, b) => (a.n ?? a.o + 0.5) - (b.n ?? b.o + 0.5));
      pairs.push(...res);
      gapO.length = 0; gapN.length = 0;
    };
    while (i < n || j < m) {
      if (i < n && j < m && ok[i] === nk[j]) { flush(); pairs.push({ o: i, n: j, kind: "same" }); i++; j++; }
      else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) { gapO.push(i++); }
      else gapN.push(j++);
    }
    flush();
    return pairs;
  }

  /** Three-way merge of a new BGA edition into the club master.
   *   oldBga  — rows doc of the edition the master was last based on
   *   newBga  — rows doc freshly extracted from the new PDF
   *   master  — rows doc of the current club master
   *  Returns proposed changes against the master; each carries `auto: true`
   *  when the club never touched that row (so the BGA change can be taken
   *  without thought) or `conflict: true` when both sides changed it. */
  function threeWay(oldBga, newBga, master, labels, sig) {
    const same = sig ? (a, b) => sig(a) === sig(b) : (a, b) => norm(a.text) === norm(b.text) && a.type === b.type;
    const changes = [];
    const label = sid => (labels && labels[sid]) || sid;
    for (const sid of Object.keys(newBga.lessons)) {
      const o = oldBga.lessons[sid] || [], nw = newBga.lessons[sid], ms = master.lessons[sid];
      if (!ms) { changes.push({ key: `${sid}:newlesson`, kind: "new-lesson", sid, label: label(sid), rows: nw }); continue; }
      const mm = new Map(ms.map(r => [r.id, r]));
      const pairs = alignRows(o, nw);
      let lastMasterId = null;
      for (const p of pairs) {
        const or = p.o != null ? o[p.o] : null, nr = p.n != null ? nw[p.n] : null;
        const mr = or ? mm.get(or.id) : null;
        const clubTouched = mr && !same(mr, or);
        if (p.kind === "same") { if (mr) lastMasterId = mr.id; continue; }
        if (p.kind === "changed") {
          if (!mr) { changes.push({ key: `${sid}:bgaadd:${nr.id}`, kind: "bga-added", sid, label: label(sid), row: nr, after: lastMasterId, auto: false, note: "The club had removed this row; the BGA has since changed it." }); continue; }
          changes.push({ key: `${sid}:bgatext:${mr.id}`, kind: "bga-text", sid, label: label(sid), id: mr.id,
                         type: nr.type, bgaBefore: or.text, bgaAfter: nr.text, master: mr.text, row: nr, old: or, masterRow: mr,
                         auto: !clubTouched, conflict: !!clubTouched });
          lastMasterId = mr.id;
        } else if (p.kind === "deleted") {
          if (!mr) continue;   // gone from both
          changes.push({ key: `${sid}:bgadel:${mr.id}`, kind: "bga-deleted", sid, label: label(sid), id: mr.id,
                         text: mr.text, bgaBefore: or.text, auto: !clubTouched, conflict: !!clubTouched });
        } else if (p.kind === "inserted") {
          changes.push({ key: `${sid}:bgaadd:${nr.id}`, kind: "bga-added", sid, label: label(sid), row: nr,
                         after: lastMasterId, auto: true });
        }
      }
    }
    for (const sid of Object.keys(oldBga.lessons))
      if (!newBga.lessons[sid] && master.lessons[sid])
        changes.push({ key: `${sid}:gonelesson`, kind: "lesson-gone", sid, label: label(sid), auto: false });
    return changes;
  }

  /** Apply the accepted three-way changes to the master rows doc. A row the
   *  BGA added keeps the id the new extraction gave it. A taken conflict uses
   *  `resolved[key]` when the super admin edited the wording, else the BGA text. */
  function applyThreeWay(master, changes, accepted, resolved = {}, cardIds = false) {
    const out = { lessons: {}, card: (master.card || []).map(r => ({ ...r })), assigned: {} };
    for (const [sid, rows] of Object.entries(master.lessons)) {
      let rs = rows.map(r => ({ ...r }));
      const mine = changes.filter(c => c.sid === sid && accepted.has(c.key));
      for (const c of mine) {
        if (c.kind === "bga-text") {
          const r = rs.find(x => x.id === c.id);
          if (r) {
            r.text = resolved[c.key] != null ? resolved[c.key] : c.bgaAfter;
            if (c.type) r.type = c.type;
            if (cardIds && c.row) { r.who = c.row.who; if (c.row.kind && c.row.kind !== r.kind) { r.kind = c.row.kind; delete r.boxes; } }
          }
        } else if (c.kind === "bga-deleted") {
          rs = rs.filter(x => x.id !== c.id);
        }
      }
      /* Insertions last, in order, each after its anchor (or after the
         previous insertion with the same anchor, to keep their order). */
      const adds = mine.filter(c => c.kind === "bga-added");
      const lastAt = new Map();
      for (const c of adds) {
        const anchor = lastAt.get(c.after) || c.after;
        const idx = anchor ? rs.findIndex(x => x.id === anchor) : 0;
        const row = { ...c.row, text: resolved[c.key] != null ? resolved[c.key] : c.row.text };
        /* A new card line always gets a brand-new id, never the one the new
           BGA card's position happened to give it: an old id could still have
           students' ticks against it. */
        if (cardIds) row.id = newCardId(row.cardType || (row.type === "heading" ? "group" : "item"));
        else if (rs.some(x => x.id === row.id)) row.id = randomId(sid);
        out.assigned[c.key] = row.id;
        rs.splice(idx < 0 ? rs.length : idx + 1, 0, row);
        lastAt.set(c.after, row.id);
      }
      out.lessons[sid] = rs;
    }
    for (const c of changes) if (c.kind === "new-lesson" && accepted.has(c.key)) out.lessons[c.sid] = c.rows.map(r => ({ ...r }));
    return out;
  }

  /* ================================================== the SPL record card
   * The card has its own Word master. Rows here carry more than the manual's:
   * a section row has the exercises it covers, a line has who may sign it
   * off, its kind, which of B/T/A/S it shows, and whether it shows at all.
   *
   * Every student's ticks are stored against a line's id, so ids are never
   * reused or reshuffled: a line added by hand, or by a new BGA card, gets a
   * fresh "c_n…" id; a section gets "grp_n…". Club sections (see clubDoc)
   * get ids carrying the club, "cl_<club>_…", so two clubs can't collide.
   */
  const KIND_LABEL = { flight: "Flight", theory: "Theory", note: "Note", milestone: "Milestone" };
  const KIND_FROM = { flight: "flight", theory: "theory", note: "note", milestone: "milestone", section: "section",
                      "flying": "flight", "theory briefing": "theory", "heading": "note" };
  const rand8 = () => { let r = ""; const a = "0123456789abcdefghjkmnpqrstvwxyz"; for (let i = 0; i < 8; i++) r += a[Math.floor(Math.random() * a.length)]; return r; };
  const newCardId = (type, prefix) => prefix ? `${prefix}${rand8()}` : type === "group" ? `grp_n${rand8()}` : `c_n${rand8()}`;
  const boxesFor = kind => kind === "milestone" ? ["sat"] : BOXES;

  function cardRowsFull(card, lessons) {
    const refOf = Object.fromEntries((lessons || []).map(l => [l.id, l.ref]));
    const rows = [];
    for (const g of card) {
      rows.push({ id: g.id, type: "group", text: g.title, show: !g.hidden,
                  exercises: (g.lessons || []).map(id => refOf[id] || id).join(", ") });
      for (const it of g.items) {
        const nob = new Set(it.nobox || []), allowed = boxesFor(it.kind);
        rows.push({ id: it.id, type: "item", text: it.t, who: it.who || "", kind: it.kind || "flight", show: !it.hidden,
                    boxes: Object.fromEntries(BOXES.map(k => [k, allowed.includes(k) ? !nob.has(k) : null])) });
      }
    }
    return rows;
  }
  function rowsToCardFull(rows, baseCard, lessons) {
    const idOf = Object.fromEntries((lessons || []).map(l => [String(l.ref).toLowerCase(), l.id]));
    const baseG = new Map((baseCard || []).map(g => [g.id, g]));
    const baseI = new Map((baseCard || []).flatMap(g => g.items).map(it => [it.id, it]));
    const out = [];
    let cur = null;
    for (const r of rows) {
      if (r.type === "group") {
        const b = baseG.get(r.id);
        cur = { ...(b ? clone(b) : {}), id: r.id, title: r.text, items: [] };
        cur.lessons = String(r.exercises || "").split(/[,;\s]+/).map(x => x.trim().replace(/^ex(ercise)?\.?/i, ""))
          .filter(Boolean).map(x => idOf[x.toLowerCase()] || null).filter(Boolean);
        if (r.show === false) cur.hidden = 1; else delete cur.hidden;
        out.push(cur);
      } else if (cur) {
        const b = baseI.get(r.id);
        const it = { ...(b ? clone(b) : {}), id: r.id, t: r.text, kind: r.kind || "flight", who: r.who ? r.who : null };
        delete it.hidden; delete it.nobox;
        if (r.show === false) it.hidden = 1;
        const allowed = boxesFor(it.kind);
        const nob = allowed.filter(k => r.boxes && r.boxes[k] === false);
        if (nob.length) it.nobox = nob;
        cur.items.push(it);
      }
    }
    return out;
  }

  const CARD_COLS2 = [1000, BODY_W - 1000 - 1500 - 1000 - 4 * 500 - 650, 1500, 1000, 500, 500, 500, 500, 650];
  const CARD_HEAD = ["ID", "Line", "Who / exercises", "Kind", "B", "T", "A", "S", "Show"];
  /** The card (or one club's sections) as its own Word document. */
  async function buildCardDocx(JSZip, card, o = {}) {
    const rows = cardRowsFull(card, o.lessons);
    const base = o.baseline ? new Map(cardRowsFull(o.baseline, o.lessons).map(r => [r.id, JSON.stringify([norm(r.text), r.who || "", r.kind || ""])])) : null;
    const differs = r => base && base.get(r.id) !== JSON.stringify([norm(r.text), r.who || "", r.kind || ""]);
    let body = para(o.title || "IMSOARING SPLTrack — SPL Record Card (club master)", { style: "Title" });
    body += para(`Version ${o.version || "?"}${o.date ? " · exported " + o.date : ""}.${o.subtitle ? " " + o.subtitle : ""}`, { italic: true });
    body += para("How to edit this document", { style: "Heading2" });
    [
      "Section rows are shaded. Lines below a section belong to it.",
      "Change wording in the Line column. Who / exercises: on a line, who may sign it off (e.g. BI(S) or FI(S)); on a section, the exercises it covers (e.g. 9, 10).",
      "Kind: Flight, Theory, Note (a heading with no boxes) or Milestone (a single S box).",
      "B, T, A, S: Y shows that box on the line, blank hides it. A dash means it never applies to that kind of line.",
      "Show = N takes a line or section off the card without deleting it — the safe way to drop something students may already have ticks against.",
      o.club ? "To add a line, insert a row in the right section with the ID left blank. The two sections are fixed." :
               "To add a line or a section, insert a row and leave its ID blank (Kind = Section for a new section). Rows can be moved up and down or between sections.",
      "Never change the grey ID column — it ties each line to the ticks already recorded against it.",
      base ? "Shaded lines differ from the card the BGA published." : "",
    ].filter(Boolean).forEach(t => { body += para("• " + t); });
    let x = tr(CARD_HEAD.map((h, i) => cell(h, CARD_COLS2[i], HEAD)).join(""), { header: true });
    for (const r of rows) {
      if (r.type === "group") {
        x += tr(cell(r.id, CARD_COLS2[0], ID_CELL) + cell(r.text, CARD_COLS2[1], { bold: true, size: 18, fill: BAND }) +
                cell(r.exercises || "", CARD_COLS2[2], { size: 16, fill: BAND }) + cell("Section", CARD_COLS2[3], { size: 16, fill: BAND, bold: true }) +
                BOXES.map((k, i) => cell("", CARD_COLS2[4 + i], { fill: BAND })).join("") +
                cell(r.show ? "Y" : "N", CARD_COLS2[8], { size: 18, fill: BAND }));
      } else {
        const fill = differs(r) ? EDITED : undefined;
        x += tr(cell(r.id, CARD_COLS2[0], ID_CELL) + cell(r.text, CARD_COLS2[1], { size: 18, fill }) +
                cell(r.who || "", CARD_COLS2[2], { size: 16, fill }) + cell(KIND_LABEL[r.kind] || r.kind, CARD_COLS2[3], { size: 16, fill }) +
                BOXES.map((k, i) => cell(r.boxes[k] === null ? "–" : r.boxes[k] ? "Y" : "", CARD_COLS2[4 + i], { size: 18, fill })).join("") +
                cell(r.show ? "Y" : "N", CARD_COLS2[8], { size: 18, fill }));
      }
    }
    body += table(CARD_COLS2, x);
    return packDocx(JSZip, body, o);
  }

  /** Read an edited card document back to rows. `card` is the current card
   *  (or the club's current sections): it says which ids are real. New rows
   *  get fresh ids; anything odd is reported, never guessed. */
  async function parseCardDocx(JSZip, data, card, o = {}) {
    const zip = await JSZip.loadAsync(data);
    const docFile = zip.file("word/document.xml");
    if (!docFile) throw new Error("That file isn't a Word document (no word/document.xml).");
    let version = null;
    const cp = zip.file("docProps/custom.xml");
    if (cp) { const m = /name="imsoaring-manual-version"[\s\S]*?<vt:lpwstr>([^<]*)</.exec(await cp.async("string")); if (m) version = m[1]; }
    const body = findAll(parseXml(await docFile.async("string")), "w:body")[0];
    const known = new Map(cardRowsFull(card, o.lessons).map(r => [r.id, r]));
    const problems = [], rows = [], seen = new Set();
    let found = false;
    for (const tbl of findAll(body, "w:tbl")) {
      const trs = kids(tbl, "w:tr").filter(t => !deletedRow(t));
      if (!trs.length) continue;
      const head = kids(trs[0], "w:tc").map(cellText).map(s => s.toLowerCase());
      if (!(head[0] === "id" && head[1] === "line" && head[3] === "kind")) continue;
      found = true;
      trs.slice(1).forEach((t, n) => {
        const c = kids(t, "w:tc").map(cellText);
        if (c.length < 9) return;
        let id = c[0].replace(/\s+/g, "");
        const kindText = c[3].toLowerCase();
        const kind = KIND_FROM[kindText];
        const text = c[1];
        if (!id && !text) return;
        if (!kind) { problems.push({ where: "Record card", msg: `Row ${n + 2} (“${text || id}”): unknown Kind “${c[3]}” — skipped.` }); return; }
        const type = kind === "section" ? "group" : "item";
        if (o.club && type === "group" && !known.has(id)) { problems.push({ where: "Club sections", msg: `A new section “${text}” can't be added — there are just the two. Skipped.` }); return; }
        if (!text) { problems.push({ where: "Record card", msg: `Row ${id || n + 2} has no wording — skipped. Set Show = N instead to take a line off the card.` }); return; }
        if (id && (!known.has(id) || known.get(id).type !== type)) {
          problems.push({ where: "Record card", msg: `ID ${id} isn't a ${type === "group" ? "section" : "line"} on this card — read as a new one.` });
          id = "";
        }
        if (id && seen.has(id)) { problems.push({ where: "Record card", msg: `ID ${id} appears twice — the second copy was read as a new line.` }); id = ""; }
        if (!id) id = newCardId(type, type === "item" ? o.idPrefix : null);
        seen.add(id);
        const row = { id, type, text, show: !/^n(o)?$/i.test(c[8]) };
        if (type === "group") row.exercises = c[2];
        else {
          row.who = c[2]; row.kind = kind;
          const allowed = boxesFor(kind);
          row.boxes = Object.fromEntries(BOXES.map((k, i) => [k, allowed.includes(k) ? yes(c[4 + i]) : null]));
        }
        if (type === "item" && !rows.some(r => r.type === "group")) { problems.push({ where: "Record card", msg: `“${text}” sits above the first section — skipped.` }); return; }
        rows.push(row);
      });
    }
    if (!found) throw new Error("No record card table found in that file.");
    return { rows, version, problems };
  }

  /** Changes between two card row lists, each with a tick box. */
  function compareCard(before, after) {
    const changes = [];
    const am = new Map(before.map(r => [r.id, r])), bm = new Map(after.map(r => [r.id, r]));
    const groupOf = rows => { const m = new Map(); let g = null; rows.forEach(r => { if (r.type === "group") g = r.id; else m.set(r.id, g); }); return m; };
    const ga = groupOf(before), gb = groupOf(after);
    const keep = lcsIds(before.map(r => r.id).filter(id => bm.has(id)), after.map(r => r.id).filter(id => am.has(id)));
    const name = id => (bm.get(id) || am.get(id) || {}).text;
    after.forEach((r, i) => {
      const o = am.get(r.id);
      const where = r.type === "group" ? r.text : name(gb.get(r.id));
      if (!o) {
        const prev = after.slice(0, i).reverse().find(x => am.has(x.id));
        changes.push({ key: `card:add:${r.id}`, kind: "card-added", id: r.id, row: r, after: prev ? prev.id : null, where });
        return;
      }
      if (norm(o.text) !== norm(r.text)) changes.push({ key: `card:text:${r.id}`, kind: "card-text", id: r.id, type: r.type, before: o.text, after: r.text, where });
      if (r.type === "item" && norm(o.who) !== norm(r.who)) changes.push({ key: `card:who:${r.id}`, kind: "card-who", id: r.id, text: r.text, before: o.who, after: r.who, where });
      if (r.type === "item" && o.kind !== r.kind) changes.push({ key: `card:kind:${r.id}`, kind: "card-kind", id: r.id, text: r.text, before: o.kind, after: r.kind, where });
      if (r.type === "group" && norm(o.exercises) !== norm(r.exercises)) changes.push({ key: `card:ex:${r.id}`, kind: "card-exercises", id: r.id, text: r.text, before: o.exercises, after: r.exercises, where });
      if (o.show !== r.show) changes.push({ key: `card:show:${r.id}`, kind: "card-show", id: r.id, type: r.type, text: r.text, show: r.show, where });
      if (r.type === "item" && o.kind === r.kind) for (const k of BOXES)
        if (o.boxes[k] !== null && o.boxes[k] !== r.boxes[k])
          changes.push({ key: `card:box:${r.id}:${k}`, kind: "card-box", id: r.id, box: k, text: r.text, shown: r.boxes[k], where });
      if (!keep.has(r.id) || (r.type === "item" && ga.get(r.id) !== gb.get(r.id)))
        changes.push({ key: `card:move:${r.id}`, kind: "card-moved", id: r.id, type: r.type, text: r.text,
                       from: name(ga.get(r.id)), to: name(gb.get(r.id)), where });
    });
    before.forEach(r => { if (!bm.has(r.id)) changes.push({ key: `card:del:${r.id}`, kind: "card-deleted", id: r.id, row: r,
      where: r.type === "group" ? r.text : name(ga.get(r.id)) }); });
    return changes;
  }

  /** Apply the ticked card changes; unticked ones keep the `before` row. */
  function applyCardChanges(before, after, changes, accepted) {
    const ok = c => accepted.has(c.key);
    const ck = new Map(changes.map(c => [c.key, c]));
    const take = (key, mine, theirs) => ck.has(key) && ok(ck.get(key)) ? theirs : mine;
    const am = new Map(before.map(r => [r.id, r]));
    let rows = [];
    for (const r of after) {
      const o = am.get(r.id);
      if (!o) { if (ok(ck.get(`card:add:${r.id}`) || { key: "" })) rows.push({ ...r }); continue; }
      if (ck.has(`card:move:${r.id}`) && !ok(ck.get(`card:move:${r.id}`))) continue;
      const row = { ...o, text: take(`card:text:${r.id}`, o.text, r.text), show: take(`card:show:${r.id}`, o.show, r.show) };
      if (r.type === "group") row.exercises = take(`card:ex:${r.id}`, o.exercises, r.exercises);
      else {
        row.who = take(`card:who:${r.id}`, o.who, r.who);
        row.kind = take(`card:kind:${r.id}`, o.kind, r.kind);
        row.boxes = row.kind === o.kind ? { ...o.boxes } : { ...r.boxes };
        if (row.kind === o.kind) for (const k of BOXES) row.boxes[k] = take(`card:box:${r.id}:${k}`, o.boxes[k], r.boxes[k]);
      }
      rows.push(row);
    }
    /* refused deletions and refused moves go back where `before` had them */
    const restore = before.filter(r => (ck.has(`card:del:${r.id}`) && !ok(ck.get(`card:del:${r.id}`))) ||
                                       (ck.has(`card:move:${r.id}`) && !ok(ck.get(`card:move:${r.id}`))));
    for (const r of restore) {
      const idx = before.indexOf(r);
      const present = new Set(rows.map(x => x.id));
      const prev = before.slice(0, idx).reverse().find(x => present.has(x.id));
      const at = prev ? rows.findIndex(x => x.id === prev.id) + 1 : 0;
      const t = ck.get(`card:text:${r.id}`);
      rows.splice(at, 0, { ...r, text: t && ok(t) ? t.after : r.text });
    }
    /* a deleted section takes nothing with it: lines left without a section
       above them would be lost, so a refused deletion is the only way for a
       section to survive, and lines always need one */
    while (rows.length && rows[0].type !== "group") rows.shift();
    return rows;
  }

  /** Three-way merge of a new BGA card: old BGA card, new BGA card, the club
   *  master. Lines are matched by their wording, so ids — and with them every
   *  student's ticks — stay with the line they belong to. Milestone lines are
   *  the app's own (like "First solo completed") and are never BGA changes. */
  function cardThreeWay(oldCard, newCard, master) {
    const flat = rows => rows.map(r => ({ ...r, type: r.type === "group" ? "heading" : "paragraph", role: "card", cardType: r.type }));
    const sig = r => [r.type, norm(r.text), norm(r.who), r.kind || ""].join("\u0000");
    const changes = threeWay({ lessons: { CARD: flat(oldCard.filter(r => r.kind !== "milestone")) } },
                             { lessons: { CARD: flat(newCard) } },
                             { lessons: { CARD: flat(master) } }, { CARD: "Record card" }, sig);
    return changes.map(c => ({ ...c, card: true }));
  }
  function applyCardThreeWay(master, changes, accepted, resolved = {}) {
    const flat = master.map(r => ({ ...r, type: r.type === "group" ? "heading" : "paragraph", role: "card", cardType: r.type }));
    const res = applyThreeWay({ lessons: { CARD: flat }, card: [] }, changes, accepted, resolved, true);
    return { rows: res.lessons.CARD.map(r => { const { role, cardType, ...rest } = r;
               const type = cardType || (r.type === "heading" ? "group" : "item");
               const row = { ...rest, type };
               if (type === "item") { row.kind = row.kind || "flight"; row.who = row.who || ""; if (row.show === undefined) row.show = true;
                 if (!row.boxes) row.boxes = Object.fromEntries(BOXES.map(k => [k, boxesFor(row.kind).includes(k) ? true : null])); }
               else { if (row.show === undefined) row.show = true; if (row.exercises === undefined) row.exercises = ""; }
               return row; }),
             assigned: res.assigned };
  }

  return {
    ROLE_ORDER, ROLE_LABEL, TYPE_LABEL, BOXES, BOX_COL,
    norm, fnv, lessonToRows, rowsToLesson, cardToRows, rowsToCard, contentToRows, rowsToContent,
    normalise, compare, applyChanges, assignNewIds, summarise, fillMissing,
    buildDocx, parseDocx, parseXml, foldEdits, alignRows, threeWay, applyThreeWay, similarity,
    cardRowsFull, rowsToCardFull, buildCardDocx, parseCardDocx, compareCard, applyCardChanges,
    cardThreeWay, applyCardThreeWay, newCardId, KIND_LABEL, packDocx,
  };
})();
if (typeof module !== "undefined" && module.exports) module.exports = ManualCore;
