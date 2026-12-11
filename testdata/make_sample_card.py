"""A small SPL training card .docx shaped like the BGA's, for testing the
browser card reader against build_content.parse_card()."""
import sys
from docx import Document

def card(path, v2=False):
    d = Document()
    t = d.add_table(rows=0, cols=4)
    def row(*cells, bold=False, merge=False):
        r = t.add_row().cells
        if merge:
            m = r[0].merge(r[3]); m.text = ""
            run = m.paragraphs[0].add_run(cells[0]); run.bold = bold
            return r
        for i, c in enumerate(cells):
            r[i].text = ""
            run = r[i].paragraphs[0].add_run(c); run.bold = bold if i == 0 else False
        return r
    row("Exercise", "Briefed", "Taught", "Satisfactory", bold=True)
    row("Exercises 1-5 - Introduction and effects of controls", bold=True, merge=True)
    row("Club safety brief including airfield operations BI(S) or FI(S)", "", "", "")
    row("Familiarisation, including all controls and instrumentation", "", "", "")
    row("Effects of controls - theory briefing", "", "", "")
    row("Exercises 6-8 - Further effects of controls", bold=True, merge=True)
    row("Straight flight", "", "", "")
    row("Turning at moderate angles of bank FI(S)", "", "", "")
    if not v2:
        row("Rudder only turns (demonstration)", "", "", "")
    row("Note: trainees should be able to fly accurately before moving on", merge=True)
    row("Exercise 9a, 9b & 10 - Stalling and spinning", bold=True, merge=True)
    row("Stall symptoms" if not v2 else "Stall symptoms and recognition", "", "", "")
    row("Recovery from the stall with minimum height loss", "", "", "")
    if v2:
        row("Stalling in the turn", "", "", "")
    # a vertical merge in the first column: the second row stands for the first
    a = t.add_row().cells; b = t.add_row().cells
    a[0].text = "Spin recovery"; a[0].merge(b[0])
    row("Optional training requirements (clubs to add or delete)", bold=True, merge=True)
    row("Flaps", "", "", "")
    d.save(path)

card(sys.argv[1], len(sys.argv) > 2 and sys.argv[2] == "v2")
