"""build_content.parse_card() on a .docx, with ids, group ids and card
corrections as the app has them; prints the card as JSON."""
import json, sys, os, hashlib, contextlib, io
MAIN = os.environ.get("SPL_MAIN") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "IMsoaringInstruct")
sys.path.insert(0, MAIN)
import build_content as bc
card = bc.parse_card(sys.argv[1])
for gi, g in enumerate(card):
    for ii, it in enumerate(g["items"]): it["id"] = f"c{gi}_{ii}"
with contextlib.redirect_stderr(io.StringIO()):
    fix = bc.Corrector(os.path.join(MAIN, "corrections.json"))
    bc.apply_corrections({"lessons": [], "reference": [], "card": card}, fix)
for g in card: g["id"] = "grp_" + hashlib.sha1(g["title"].encode("utf-8")).hexdigest()[:8]
print(json.dumps(card, ensure_ascii=False))
