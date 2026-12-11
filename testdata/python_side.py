"""Runs the real Python pipeline (extract_manual.py + build_content.py) over a
PDF with a given section map and prints {lessons, reference} as JSON — the
reference the browser extractor is compared against."""
import json, sys, os, contextlib, io
MAIN = os.environ.get("SPL_MAIN") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "IMsoaringInstruct")
sys.path.insert(0, MAIN)
import pdfplumber
import extract_manual as em
import build_content as bc

pdf_path, spec_path = sys.argv[1], sys.argv[2]
spec = json.load(open(spec_path))
manual = {}
with pdfplumber.open(pdf_path) as pdf:
    for s in spec:
        title, order, blocks = em.extract_range(pdf, s["first"], s["last"])
        manual[s["id"]] = {"id": s["id"], "ref": s.get("ref", s["id"]), "name": s["name"],
                           "kind": s.get("kind", "lesson"), "pages": [s["first"], s["last"]],
                           "title": title, "order": order, "blocks": blocks}
patter = bc.split_patter(manual["N"]) if "N" in manual else {}
lessons, reference = [], []
for sid, sec in manual.items():
    pages = {}
    for heading in sec["order"]:
        role = bc.role_of(heading)
        label = bc.fix_spacing(heading).title() if heading != "OVERVIEW" else "Syllabus"
        for i, sub in enumerate(sec["blocks"][heading]):
            pts = bc.to_points(sub["p"], sid)
            if not pts: continue
            pages.setdefault(role, []).append({"h": sub["h"] or (label if i == 0 else None), "of": label,
                                               "sub": 1 if sub["h"] else 0, "p": pts})
    entry = {"id": sid, "ref": sec["ref"], "name": sec["name"], "pages": sec["pages"], "sections": pages,
             "patter": [], "refcards": []}
    (lessons if sec["kind"] == "lesson" else reference).append(entry)
doc = {"lessons": lessons, "reference": reference, "card": []}
with contextlib.redirect_stderr(io.StringIO()):
    fix = bc.Corrector(os.path.join(MAIN, "corrections.json"))
    bc.apply_corrections(doc, fix)
bc.assign_heading_ids(doc)
print(json.dumps({"lessons": lessons, "reference": reference}, ensure_ascii=False))
