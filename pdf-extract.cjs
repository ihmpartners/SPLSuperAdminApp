/* pdf-extract — the BGA Instructor Manual PDF to the app's content shape,
 * in the browser (pdf.js), for the super-admin app's "New BGA edition".
 *
 * A port of extract_manual.py + build_content.py, kept deliberately close to
 * them: the same page geometry, the same heading tests, the same paragraph
 * joining, the same role table, the same corrections.json and the same
 * paragraph ids (SHA-1 of the words). That last part matters most — when a
 * paragraph's text is unchanged between editions it gets exactly the id it
 * had before, so the three-way comparison lines it straight up.
 *
 * pdf.js reports text in runs rather than words, so each run is split into
 * words with positions shared out by character count. Bold is read from the
 * font's real name, which pdf.js only exposes once a page's operator list
 * has been fetched (with fontExtraProperties on).
 */
const PdfExtract = (() => {
  "use strict";

  /* -------------------------------------------- extract_manual.py geometry */
  const COL_SPLIT = 297.0, HEADER_CUT = 70.0, FOOTER_CUT = 780.0, LINE_TOL = 3.0, GAP = 1.0;
  const PARA = "\u0000PARA";

  /* ------------------------------------------------- Python-ish regex bits */
  const W = "[\\p{L}\\p{N}_]";
  const isUpper = c => c !== c.toLowerCase() && c === c.toUpperCase();
  const isAlpha = c => /\p{L}/u.test(c);

  /* ------------------------------------------------------------- SHA-1 */
  function sha1(str) {
    const bytes = typeof TextEncoder !== "undefined" ? new TextEncoder().encode(str)
      : Uint8Array.from(unescape(encodeURIComponent(str)), ch => ch.charCodeAt(0));
    const ml = bytes.length * 8;
    const withPad = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
    withPad.set(bytes); withPad[bytes.length] = 0x80;
    const dv = new DataView(withPad.buffer);
    dv.setUint32(withPad.length - 4, ml >>> 0); dv.setUint32(withPad.length - 8, Math.floor(ml / 2 ** 32));
    let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    const w = new Uint32Array(80);
    for (let off = 0; off < withPad.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i = 0; i < 80; i++) {
        const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
        const k = i < 20 ? 0x5A827999 : i < 40 ? 0x6ED9EBA1 : i < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
        const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }
    return [h0, h1, h2, h3, h4].map(x => x.toString(16).padStart(8, "0")).join("");
  }

  /* ------------------------------------------- pdf.js -> characters
     pdf.js's own text runs lose spacing the PDF really has (this manual sets
     justified text with real space glyphs that overlap the next letter, and
     pdf.js drops them), so positions are worked out glyph by glyph from the
     operator list instead — the way pdfminer (under pdfplumber) does it:
     each glyph at the text rendering matrix, advanced by its width plus
     character and word spacing, with TJ adjustments in between. */
  const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
                         m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
                         m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  const LIGATURES = { "\ufb00": "ff", "\ufb03": "ffi", "\ufb04": "ffl", "\ufb01": "fi", "\ufb02": "fl", "\ufb06": "st", "\ufb05": "st" };
  async function pageChars(page, OPS) {
    const view = page.view;                      // [x0, y0, x1, y1] of the media box
    const H = view[3], X0 = view[0];
    const ops = await page.getOperatorList();
    const fonts = new Map();
    const font = id => {
      if (!fonts.has(id)) { let f = null; try { f = page.commonObjs.get(id); } catch {} fonts.set(id, f); }
      return fonts.get(id);
    };
    let st = { ctm: [1, 0, 0, 1, 0, 0], font: null, size: 0, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0 };
    const stack = [];
    let tm = [1, 0, 0, 1, 0, 0], tlm = tm;
    const chars = [];
    const moveText = (x, y) => { tlm = mul([1, 0, 0, 1, x, y], tlm); tm = tlm; };
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], a = ops.argsArray[i];
      switch (fn) {
        case OPS.save: stack.push({ ...st }); break;
        case OPS.restore: if (stack.length) st = stack.pop(); break;
        case OPS.transform: st.ctm = mul(a, st.ctm); break;
        case OPS.paintFormXObjectBegin: stack.push({ ...st }); if (a && a[0]) st.ctm = mul(a[0], st.ctm); break;
        case OPS.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
        case OPS.beginText: tm = tlm = [1, 0, 0, 1, 0, 0]; break;
        case OPS.setFont: st.font = font(a[0]); st.size = a[1]; break;
        case OPS.setCharSpacing: st.cs = a[0]; break;
        case OPS.setWordSpacing: st.ws = a[0]; break;
        case OPS.setHScale: st.hs = a[0] / 100; break;
        case OPS.setLeading: st.lead = a[0]; break;
        case OPS.setTextRise: st.rise = a[0]; break;
        case OPS.setTextMatrix: tm = tlm = a.slice(0, 6); break;
        case OPS.moveText: moveText(a[0], a[1]); break;
        case OPS.setLeadingMoveText: st.lead = -a[1]; moveText(a[0], a[1]); break;
        case OPS.nextLine: moveText(0, -st.lead); break;
        case OPS.showText: {
          const f = st.font || {};
          const fm = (f.fontMatrix && f.fontMatrix[0]) || 0.001;
          /* pdfminer places a glyph's box using the font descriptor's
             Descent; for these fonts that is the bottom of the font's bbox,
             which pdf.js does pass through (its own .descent is normalised
             and doesn't match). Standard fonts have no bbox; use pdf.js's
             value, or none at all, as pdfminer does. */
          const descent = Array.isArray(f.bbox) && f.bbox.length === 4 ? f.bbox[1] / 1000
            : (typeof f.descent === "number" && isFinite(f.descent) ? f.descent : 0);
          const fname = f.name || f.loadedName || "";
          const cidOnly = /^[A-Z]{6}\+(Wingdings|Webdings|WPMath[A-Za-z]*|Symbol|ZapfDingbats)(-Regular)?$/i.test(fname);
          for (const g of a[0]) {
            if (typeof g === "number") { tm = mul([1, 0, 0, 1, -g / 1000 * st.size * st.hs, 0], tm); continue; }
            if (!g) continue;
            const w0 = (g.width || 0) * fm;
            const trm = mul([st.size * st.hs, 0, 0, st.size, 0, st.rise], mul(tm, st.ctm));
            const size = Math.abs(trm[3]) || Math.abs(trm[1]);
            const x0 = trm[4] - X0, x1 = x0 + w0 * trm[0];
            const y = trm[5];
            let text = g.unicode || "";
            if (LIGATURES[text]) text = LIGATURES[text];
            /* Embedded symbol fonts with no Unicode map (Wingdings checkboxes,
               WordPerfect maths ticks, a subset "Symbol") come out of pdfminer
               as "(cid:N)", which the cleaner strips. pdf.js guesses a letter
               for them ("C", "®"), so mark them the same way. */
            if (cidOnly) text = "(cid:0)";
            chars.push({ text, x0, x1, top: H - (y + (descent + 1) * size), size, fontname: fname });
            const adv = (w0 * st.size + st.cs + (g.isSpace ? st.ws : 0)) * st.hs;
            tm = mul([1, 0, 0, 1, adv, 0], tm);
          }
          break;
        }
      }
    }
    return chars;
  }

  /* pdfplumber's extract_words: consecutive characters sharing the extra
     attributes (size, font) form a run; each run is clustered into lines by
     top within 3pt and sorted left to right; a blank, a step back, or a gap
     of more than 3pt starts a new word. */
  function clusterBy(xs, key, tol) {
    const vals = [...new Set(xs.map(key))].sort((p, q) => p - q);
    const idx = new Map(); let g = -1, last = null;
    for (const v of vals) { if (last === null || v > last + tol) g++; idx.set(v, g); last = v; }
    const groups = [];
    xs.map(x => [x, idx.get(key(x))]).sort((p, q) => p[1] - q[1])
      .forEach(([x, k]) => { if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, xs: [] }); groups[groups.length - 1].xs.push(x); });
    return groups.map(gr => gr.xs);
  }
  function charsToWords(chars, withAttrs) {
    const words = [];
    const runs = [];
    for (const c of chars) {
      const k = withAttrs ? c.size + "\u0000" + c.fontname : "";
      if (!runs.length || runs[runs.length - 1].k !== k) runs.push({ k, cs: [] });
      runs[runs.length - 1].cs.push(c);
    }
    for (const run of runs) {
      for (const line of clusterBy(run.cs, c => c.top, 3)) {
        const sorted = line.slice().sort((p, q) => p.x0 - q.x0);
        let cur = [];
        const flush = () => { if (cur.length) words.push({ text: cur.map(c => c.text).join(""),
          x0: Math.min(...cur.map(c => c.x0)), x1: Math.max(...cur.map(c => c.x1)), top: Math.min(...cur.map(c => c.top)),
          size: cur[0].size, fontname: cur[0].fontname }); cur = []; };
        for (const c of sorted) {
          if (/^\s+$/.test(c.text)) { flush(); continue; }
          if (cur.length) {
            const p = cur[cur.length - 1];
            if (c.x0 < p.x0 || c.x0 > p.x1 + 3 || Math.abs(c.top - p.top) > 3) flush();
          }
          cur.push(c);
        }
        flush();
      }
    }
    return words;
  }
  async function pageWords(page, OPS) {
    const chars = await pageChars(page, OPS);
    return { words: charsToWords(chars, true), plain: charsToWords(chars, false) };
  }

  /* ------------------------------------------------- extract_manual.py */
  function wordsToLines(words) {
    const lines = []; let cur = [], top = null;
    const pyRound = v => { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 ? f + 1 : f); };
    const sorted = words.slice().sort((p, q) => (pyRound(p.top / LINE_TOL) - pyRound(q.top / LINE_TOL)) || (p.x0 - q.x0));
    for (const w of sorted) {
      if (top === null || Math.abs(w.top - top) <= LINE_TOL) { cur.push(w); if (top === null) top = w.top; }
      else { lines.push(cur); cur = [w]; top = w.top; }
    }
    if (cur.length) lines.push(cur);
    return lines;
  }
  function lineText(line) {
    let out = "", prev = null;
    for (const w of line) { if (prev) out += (w.x0 - prev.x1) < GAP ? "" : " "; out += w.text; prev = w; }
    return out.trim();
  }
  const allBold = line => line.length && line.every(w => /Bold/.test(w.fontname));
  const upperShare = txt => { const L = [...txt].filter(isAlpha); return L.length ? L.filter(isUpper).length / L.length : 0; };
  function isSubheading(line) {
    if (!allBold(line)) return false;
    const txt = lineText(line);
    if (!(txt.length > 3 && txt.length <= 90) || txt.endsWith(".")) return false;
    if (Math.max(...line.map(w => w.size)) > 9.6) return false;
    if (![...txt].some(isAlpha)) return false;
    if (upperShare(txt) > 0.85) return false;
    return /^[([]?[a-zA-Z0-9]/.test(txt);
  }
  function isHeading(line) {
    if (!line.length) return false;
    const txt = lineText(line);
    if (txt.length < 3 || txt.length > 60) return false;
    if (!line.every(w => /Bold/.test(w.fontname))) return false;
    if (Math.max(...line.map(w => w.size)) < 9.8) return false;
    if (![...txt].some(isAlpha)) return false;
    return upperShare(txt) > 0.85;
  }
  function pageBlocks(allWords) {
    const words = allWords.filter(w => HEADER_CUT < w.top && w.top < FOOTER_CUT);
    if (!words.length) return [];
    const titleWords = words.filter(w => w.size >= 14).sort((a, b) => a.x0 - b.x0);
    const title = titleWords.map(w => w.text).join(" ").trim();
    const body = words.filter(w => w.size < 14);
    const out = [];
    if (title) out.push(["title", title]);
    const left = body.filter(w => w.x0 < COL_SPLIT), right = body.filter(w => w.x0 >= COL_SPLIT);
    const groups = (left.length < 15 || right.length < 15) ? [body] : [left, right];
    for (const g of groups) {
      const lines = wordsToLines(g);
      const gaps = [];
      for (let i = 0; i < lines.length - 1; i++) gaps.push(lines[i + 1][0].top - lines[i][0].top);
      gaps.sort((a, b) => a - b);
      const lead = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
      let prevTop = null;
      for (const line of lines) {
        const txt = lineText(line);
        if (!txt) continue;
        if (prevTop !== null && lead && (line[0].top - prevTop) > lead * 1.45) out.push(["break", ""]);
        prevTop = line[0].top;
        if (isHeading(line)) out.push(["heading", txt]);
        else if (isSubheading(line)) out.push(["subheading", txt]);
        else out.push(["text", txt]);
      }
    }
    return out;
  }
  const BULLET_RE = /^\s*[•●▪o\-–]\s+/;
  function bulletise(lines) {
    const items = []; let buf = "";
    for (const ln of lines) {
      if (ln === PARA) { if (buf) items.push(buf.trim()); buf = ""; continue; }
      if (BULLET_RE.test(ln)) { if (buf) items.push(buf.trim()); buf = ln.replace(BULLET_RE, "• "); }
      else if (buf.startsWith("•")) buf += " " + ln.trim();
      else if (buf && /[.:;!?]$/.test(buf)) { items.push(buf.trim()); buf = ln.trim(); }
      else buf = (buf + " " + ln.trim()).trim();
    }
    if (buf) items.push(buf.trim());
    return items.map(it => it.replace(/\s+/g, " ").trim()).filter(it => it.length > 1);
  }
  function extractRange(pages, first, last) {
    const blocks = {}, order = []; let title = null, current = "OVERVIEW", sub = null; const pending = [];
    const flush = () => {
      if (pending.length) {
        const body = bulletise(pending);
        if (body.length) { (blocks[current] = blocks[current] || []).push({ h: sub, p: body }); if (!order.includes(current)) order.push(current); }
      }
      pending.length = 0;
    };
    for (let p = first; p <= last; p++) {
      for (const [kind, txt] of pages[p - 1] || []) {
        if (kind === "title") title = title || txt;
        else if (kind === "heading") { flush(); current = txt.replace(/\s+/g, " ").trim().replace(/:+$/, ""); sub = null; }
        else if (kind === "subheading") { flush(); sub = txt.replace(/\s+/g, " ").trim().replace(/:+$/, ""); }
        else if (kind === "break") pending.push(PARA);
        else pending.push(txt);
      }
    }
    flush();
    return { title, order, blocks };
  }
  /** Running header of each page, for finding where each chapter starts. */
  function headerOf(allWords) {
    return allWords.filter(w => 25 < w.top && w.top < HEADER_CUT).sort((a, b) => a.x0 - b.x0)
      .filter(w => !/^(Edition|\d+|Oct|Sep|Feb|March|May|July|SEP|↑)/.test(w.text))
      .map(w => w.text).join(" ").replace(/\s+/g, " ").trim();
  }

  /* -------------------------------------------------- build_content.py */
  function clean(s) {
    s = s.replace(//g, "•");
    s = s.replace(/\(cid:\d+\)\s*/g, "");
    s = s.replace(/\s+/g, " ");
    s = s.replace(/(?<![\p{L}\p{N}_])([B-HJ-Z]) ([a-z]{2,})/gu, "$1$2");
    s = s.replace(new RegExp(`(${W}{3,}) (s|ly|ing|ed)(?!${W})`, "gu"), "$1$2");
    s = s.replace(/\s+([,.;:!?])/g, "$1");
    s = s.replace(new RegExp(`(${W}) - (${W})`, "gu"), "$1-$2");
    s = s.replace(/\s*•\s*/g, "• ");
    return s.trim();
  }
  const ROLES = [
    ["faults", /COMMON (DIFFICULT|FAULT|ERROR|PROBLEM)|DIFFICULTIES|FAULTS/],
    ["debrief", /DE\s*-?\s*BRIEF/],
    ["attempt", /TRAINEE ATTEMPT|TRAINEE PRACTICE|STUDENT ATTEMPT|PRACTICE|TRAINEE|LESSON$|EXERCISES?$/],
    ["demo", /DEMONSTRAT|PATTER|MANOEUVRE/],
    ["tem", /^TEM|THREAT|ERROR MANAGEMENT|AIRMANSHIP/],
    ["theory", /THEORY|PRINCIPLES|AERODYNAM|MACCREADY/],
    ["brief", /AIR\s*-?\s*EXERCISE|BRIEFING POINTS|PRE\s*-?\s*FLIGHT BRIEF|PREFLIGHT|BY GLIDER|BRIEFINGS?$/],
    ["intro", /INTRODUCTION|OVERVIEW|ADVICE TO INSTRUCTORS/],
  ];
  const SPACE_FIX = ["AIR", "EXERCISE", "BRIEFING", "BRIEFINGS", "MANOEUVRE", "DEMONSTRATION", "THEORY", "COMMON",
                     "DIFFICULTIES", "TRAINEE", "ATTEMPT", "STALL", "LESSON", "AND", "TURN"];
  function fixSpacing(h) {
    for (const w of SPACE_FIX.slice().sort((a, b) => b.length - a.length))
      h = h.replace(new RegExp(`(?<=[A-Z])${w}(?=[A-Z])`, "g"), ` ${w} `);
    h = h.replace(/\s+/g, " ").trim();
    h = h.replace(/\s*-\s*/g, "-");
    return h.replace(/\s+/g, " ").trim();
  }
  function roleOf(heading) {
    const h = fixSpacing(heading).toUpperCase();
    for (const [role, pat] of ROLES) if (pat.test(h)) return role;
    return "theory";
  }
  /** Python's str.title(): capitalise after any non-letter. */
  const pyTitle = s => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  function makeCorrector(spec) {
    const rules = ((spec && spec.rules) || []).map(r => ({
      pat: r.regex ? new RegExp(r.regex.replace(/\(\?P<(\w+)>/g, "(?<$1>"), "gu")
                   : new RegExp(r.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
      to: (r.replace || "").replace(/\\(\d)/g, "$$$1"),
      scope: r.in || null, where: r.where || null, label: r.find || r.regex, hits: 0 }));
    const fix = (text, sid, ref, where) => {
      if (!text) return text;
      for (const r of rules) {
        if (r.scope && r.scope !== sid && r.scope !== ref) continue;
        if (r.where && r.where !== where) continue;
        const k = (text.match(r.pat) || []).length;
        if (k) { r.hits += k; text = text.replace(r.pat, r.to); }
      }
      return text;
    };
    fix.unused = () => rules.filter(r => !r.hits).map(r => r.label);
    return fix;
  }

  /** One section's raw blocks -> app sections, as build_content.main does. */
  function buildSection(spec, raw, seen) {
    const pid = text => {
      let id = `${spec.id}.${sha1(spec.id + "\u0000" + text).slice(0, 8)}`;
      seen.set(id, (seen.get(id) || 0) + 1);
      const n = seen.get(id); return n > 1 ? `${id}-${n}` : id;
    };
    const toPoints = items => {
      const out = [];
      for (const it of items) {
        let t = clean(it); if (!t) continue;
        const bullet = t.startsWith("•");
        t = t.replace(/^[• ]+/, "").trim();
        out.push({ t, b: bullet, i: pid(t) });
      }
      return out;
    };
    const pages = {};
    for (const heading of raw.order) {
      const role = roleOf(heading);
      const label = heading !== "OVERVIEW" ? pyTitle(fixSpacing(heading)) : "Syllabus";
      raw.blocks[heading].forEach((sub, i) => {
        const pts = toPoints(sub.p);
        if (!pts.length) return;
        (pages[role] = pages[role] || []).push({ h: sub.h || (i === 0 ? label : null), of: label, sub: sub.h ? 1 : 0, p: pts });
      });
    }
    return { id: spec.id, ref: spec.ref, name: spec.name, pages: [spec.first, spec.last], sections: pages, patter: [], refcards: [] };
  }
  function applyCorrections(sec, fix) {
    const sid = sec.id, ref = sec.ref;
    sec.name = fix(sec.name, sid, ref, "heading");
    for (const blocks of Object.values(sec.sections)) for (const b of blocks) {
      b.h = fix(b.h, sid, ref, "heading");
      for (const p of b.p) p.t = fix(p.t, sid, ref, "text");
    }
  }
  function headingId(sid, text) { return `${sid}.h${sha1(sid + "\u0000h\u0000" + text).slice(0, 8)}`; }
  function assignHeadingIds(sec) {
    const seen = new Map();
    sec.ti = `${sec.id}.title`;
    for (const blocks of Object.values(sec.sections)) {
      const parent = {};
      for (const b of blocks) {
        if (b.h) {
          let hid = headingId(sec.id, b.h);
          seen.set(hid, (seen.get(hid) || 0) + 1);
          if (seen.get(hid) > 1) hid = `${hid}-${seen.get(hid)}`;
          b.hi = hid;
          if (!b.sub) parent[b.of] = hid;
        }
        if (b.sub && parent[b.of]) b.oi = parent[b.of];
      }
    }
  }

  /* --------------------------------------------------------- section map
     Every chapter opens with its title set large (17-20pt) at the top of its
     first page; the running header is no use for this, as it often only
     changes a page later. Titles are matched to the club's known chapters by
     their words (stems, so "Winch launch" finds "Winch launching"), strictly
     in page order, and where two pages fit equally well the one nearest
     where that chapter used to be wins. The BGA's own numbering in titles is
     not relied on - it isn't consistent ("5B" for airbrakes, "11d" for car
     launching). A chapter runs to the page before the next one starts. */
  const STOP = new Set(["and", "the", "of", "with", "for", "to", "from", "a", "an", "in", "on", "ex", "exercise", "exercises"]);
  const stems = s => String(s).toLowerCase().replace(/(?<=[a-z])[\u2010-\u2015-]\s*/g, "").replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+[a-z]?$/.test(w)).map(w => w.slice(0, 4));
  function titleOf(words) {
    return words.filter(w => w.size >= 17 && w.top < 250).sort((a, b) => a.top - b.top || a.x0 - b.x0)
      .map(w => w.text).join(" ").replace(/\s+/g, " ").trim();
  }
  function mapSections(titles, known, previous, numPages) {
    const pagesWithTitle = titles.map((t, i) => ({ page: i + 1, t, st: new Set(stems(t)) })).filter(x => x.t);
    const prevOf = id => previous && previous.find(p => p.id === id);
    const order = known.slice().sort((a, b) => ((prevOf(a.id) || {}).first || 0) - ((prevOf(b.id) || {}).first || 0));
    const found = [], warnings = [];
    let after = 0, shift = 0;
    for (const k of order) {
      const want = stems(k.name);
      const old = prevOf(k.id);
      const expect = old ? old.first + shift : after + 1;
      let best = null, bs = -1;
      for (const c of pagesWithTitle) {
        if (c.page <= after) continue;
        const hit = want.length ? want.filter(w => c.st.has(w)).length / want.length : 0;
        if (hit < 0.5) continue;
        const score = hit - 0.002 * Math.abs(c.page - expect);
        if (score > bs) { bs = score; best = c; }
      }
      if (best) {
        found.push({ ...k, first: best.page, title: best.t });
        after = best.page; if (old) shift = best.page - old.first;
      } else {
        warnings.push(`Couldn't find the first page of ${k.kind === "lesson" ? "Exercise" : "Section"} ${k.ref} \u2014 ${k.name} from its title; ` +
                      (old ? `assumed it moved with the chapters around it (from p.${old.first}). Check it.` : "it was left out."));
        if (old) { found.push({ ...k, first: old.first + shift, guessed: true }); after = old.first + shift; }
      }
    }
    found.sort((a, b) => a.first - b.first);
    found.forEach((f, i) => { f.last = i + 1 < found.length ? Math.max(f.first, found[i + 1].first - 1) : numPages; });
    const used = new Set(found.map(f => f.first));
    const firstPage = found.length ? found[0].first : 0;
    const unknown = pagesWithTitle.filter(c => c.page > firstPage && !used.has(c.page) && !found.some(f => f.first < c.page && c.page <= f.last));
    return { sections: found, unknown, warnings };
  }

  /* ------------------------------------------------------------- driver */
  /** Read a whole manual. `o.known` is the current master content (gives the
   *  chapter list: ids, refs, names and kinds); `o.sections` may give page
   *  ranges outright (skips header matching); `o.corrections` is
   *  corrections.json. Returns { lessons, reference, stats, warnings, map }. */
  async function extract(pdfjsLib, data, o = {}) {
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(data), fontExtraProperties: true, isEvalSupported: false }).promise;
    const n = doc.numPages, pages = [], headers = [];
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const { words } = await pageWords(page, pdfjsLib.OPS);
      headers.push(titleOf(words));
      pages.push(pageBlocks(words));
      page.cleanup();
      if (o.onProgress) o.onProgress(i, n, `Reading page ${i} of ${n}`);
    }
    const known = o.known
      ? o.known.reference.map(l => ({ id: l.id, ref: l.ref, name: l.name, kind: "ref" }))
          .concat(o.known.lessons.map(l => ({ id: l.id, ref: l.ref, name: l.name, kind: "lesson" })))
      : (o.sections || []);
    const map = o.sections ? { sections: o.sections, unknown: [], warnings: [] } : mapSections(headers, known, o.previous, n);
    const fix = makeCorrector(o.corrections || (typeof DEFAULT_CORRECTIONS !== "undefined" ? DEFAULT_CORRECTIONS : null));
    const seen = new Map();
    /* build_content.py reads the patter section (N) once, for the Patter
       tabs, before building any chapter — which advances the duplicate-id
       counter for N's paragraphs. Do the same, so N's ids come out the same. */
    const nSpec = map.sections.find(s => s.id === "N");
    if (nSpec) {
      const raw = extractRange(pages, nSpec.first, nSpec.last);
      for (const heading of raw.order) {
        if (!/\bEx\.?\s*[0-9]+[a-d]?/i.test(heading)) continue;
        const flat = [];
        for (const sub of raw.blocks[heading]) { if (sub.h) flat.push(sub.h); flat.push(...sub.p); }
        for (const it of flat) {
          let t = clean(it); if (!t) continue;
          t = t.replace(/^[\u2022 ]+/, "").trim();
          const id = `N.${sha1("N\u0000" + t).slice(0, 8)}`;
          seen.set(id, (seen.get(id) || 0) + 1);
        }
      }
    }
    const lessons = [], reference = [];
    const ordered = known.map(k => map.sections.find(s => s.id === k.id)).filter(Boolean);
    for (const spec of ordered) {
      const sec = buildSection(spec, extractRange(pages, spec.first, spec.last), seen);
      applyCorrections(sec, fix);
      assignHeadingIds(sec);
      (spec.kind === "lesson" ? lessons : reference).push(sec);
    }
    const warnings = map.warnings.slice();
    if (map.unknown.length) warnings.push(`Chapter titles that match nothing the club has: ${map.unknown.slice(0, 8).map(u => `p.${u.page} \u201c${u.t}\u201d`).join(", ")}${map.unknown.length > 8 ? "\u2026" : ""}. If the BGA added a chapter, it isn't included.`);
    doc.destroy();
    return { lessons, reference, warnings, map: map.sections, stats: { pages: n }, unusedCorrections: fix.unused() };
  }

  /* ============================================== the BGA SPL card (.docx)
     A port of build_content.py's parse_card(), reading cells the way
     python-docx does: a horizontally merged cell repeats across the columns
     it spans, a vertically merged one stands for the cell it continues, and
     a paragraph's text is its direct runs and hyperlinks, with tabs and line
     breaks kept. Ids come out as build_content gives them (c<section>_<line>,
     grp_<sha1 of the title>); the three-way merge then matches lines by
     wording so the club master's own ids are what survive. */
  const GROUP_RE = /^(Exercises?\b|Additional\b|Optional\b|On completion|Pre-solo)/i;
  const SKIP_RE = /^(Name|Date|Exercise|Briefed|Taught|Satisfactory)$/i;
  const CARD_MAP = [
    [/1-5|introduction and effects/i, ["L1", "L2", "L3", "L4", "L5", "L5a"]],
    [/6-8/i, ["L6", "L7", "L8"]],
    [/9a|9b|stalling and spinning/i, ["L9", "L10"]],
    [/11a|winch/i, ["L11a"]],
    [/11b|aerotow/i, ["L11b"]],
    [/11c|car launch/i, ["L11c"]],
    [/11d|self launch/i, ["L11d"]],
    [/\b12\b|circuit, approach/i, ["L12", "L12b", "L12c"]],
    [/additional preparation/i, ["L3"]],
    [/\b13\b|first solo|prior to f/i, ["L13"]],
    [/\b14\b|advanced turning/i, ["L14"]],
    [/15a|15b|15c|soaring/i, ["L15a", "L15b", "L15c"]],
    [/\b16\b|out.?landing/i, ["L16"]],
    [/17a|flight planning/i, ["L17a", "L17b", "L17c"]],
    [/17b|17c|navigation/i, ["L17b", "L17c"]],
    [/optional training/i, ["L5b", "L5c"]],
  ];
  const lessonsFor = title => { for (const [re, ids] of CARD_MAP) if (re.test(title)) return ids.slice(); return []; };

  function readCardXml(xml, parseXml, corrections) {
    const kids = (n, name) => (n.children || []).filter(c => c.name === name);
    const find = (n, name, out = []) => { for (const c of n.children || []) { if (c.name === name) out.push(c); else if (c.name && c.name !== "w:tbl") find(c, name, out); } return out; };
    const attr = (n, k) => n && n.attrs ? n.attrs[k] : undefined;
    const unesc = t => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
    const runText = r => (r.children || []).map(c => {
      if (c.name === "w:t") return unesc((c.children || []).map(x => x.text || "").join(""));
      if (c.name === "w:tab" || c.name === "w:ptab") return "\t";
      if (c.name === "w:cr") return "\n";
      if (c.name === "w:br") { const t = attr(c, "w:type"); return !t || t === "textWrapping" ? "\n" : ""; }
      if (c.name === "w:noBreakHyphen") return "-";
      return "";
    }).join("");
    const paraText = p => (p.children || []).map(c => c.name === "w:r" ? runText(c)
      : c.name === "w:hyperlink" ? kids(c, "w:r").map(runText).join("") : "").join("");
    const cellText = tc => kids(tc, "w:p").map(paraText).join("\n");
    const isBold = r => { const rpr = kids(r, "w:rPr")[0]; const b = rpr && kids(rpr, "w:b")[0];
      if (!b) return false; const v = attr(b, "w:val"); return v === undefined || !/^(0|false|off)$/i.test(v); };
    const cellBold = tc => kids(tc, "w:p").some(p => kids(p, "w:r").some(isBold));
    const span = tc => { const pr = kids(tc, "w:tcPr")[0]; const g = pr && kids(pr, "w:gridSpan")[0]; return g ? +attr(g, "w:val") || 1 : 1; };
    const vmerge = tc => { const pr = kids(tc, "w:tcPr")[0]; const v = pr && kids(pr, "w:vMerge")[0]; if (!v) return null; return attr(v, "w:val") || "continue"; };
    const before = tr => { const pr = kids(tr, "w:trPr")[0]; const g = pr && kids(pr, "w:gridBefore")[0]; return g ? +attr(g, "w:val") || 0 : 0; };

    const body = find(parseXml(xml), "w:body")[0];
    const groups = []; let cur = null;
    for (const tbl of find(body, "w:tbl")) {
      let aboveGrid = [];
      for (const tr of kids(tbl, "w:tr")) {
        const grid = []; let off = before(tr);
        const cells = [];
        for (const tc of kids(tr, "w:tc")) {
          let root = tc;
          if (vmerge(tc) === "continue" && aboveGrid[off]) root = aboveGrid[off];
          for (let k = 0; k < span(tc); k++) grid[off + k] = root;
          if (!cells.includes(root)) cells.push(root);
          off += span(tc);
        }
        aboveGrid = grid;
        if (!cells.length) continue;
        let first = clean(cellText(cells[0]));
        if (!first || SKIP_RE.test(first)) continue;
        const bold = cellBold(cells[0]);
        const fullWidth = cells.length <= 2;
        if (fullWidth && bold && GROUP_RE.test(first) && first.length < 200) {
          cur = { title: first, lessons: lessonsFor(first), items: [] }; groups.push(cur); continue;
        }
        if (!cur) { cur = { title: "Exercises 1-5 — Introduction and effects of controls", lessons: lessonsFor("1-5"), items: [] }; groups.push(cur); }
        const kind = /theory briefing|self.?brief/i.test(first) ? "theory" : fullWidth ? "note" : "flight";
        let who = null;
        const m = /\b(BI\(S\) or FI\(S\)|FI\(S\))\s*$/.exec(first);
        if (m) { who = m[1]; first = first.slice(0, m.index).trim(); }
        cur.items.push({ t: clean(first), kind, who });
      }
    }
    const card = groups.filter(g => g.items.length);
    const fix = makeCorrector(corrections || null);
    card.forEach((g, gi) => {
      g.title = fix(g.title, null, null, "card");
      g.id = "grp_" + sha1(g.title).slice(0, 8);
      g.items.forEach((it, ii) => { it.t = fix(it.t, null, null, "card"); it.id = `c${gi}_${ii}`; });
    });
    return card;
  }
  async function readCardDocx(JSZip, data, o = {}) {
    const zip = await JSZip.loadAsync(data);
    const f = zip.file("word/document.xml");
    if (!f) throw new Error("That file isn't a Word document.");
    return readCardXml(await f.async("string"), o.parseXml, o.corrections !== undefined ? o.corrections
      : (typeof DEFAULT_CORRECTIONS !== "undefined" ? DEFAULT_CORRECTIONS : null));
  }

  return { readCardDocx, readCardXml, lessonsFor, extract, mapSections, titleOf, pageBlocks, extractRange, buildSection, clean, roleOf, fixSpacing, sha1, makeCorrector, pageWords, headerOf };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PdfExtract;
