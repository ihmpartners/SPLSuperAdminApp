"""Builds a small PDF laid out like the BGA Instructor Manual, for testing the
browser extractor against extract_manual.py: A4, running header, a 16pt
title, two columns, bold upper-case 10pt headings, bold mixed-case 9pt
sub-headings, bullets, paragraph gaps, wrapped lines, and a patter section."""
import sys
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

W, H = A4
LEAD = 11.0
COLS = (50, 315)
COLW = 230

def wrap(c, text, font, size, width):
    words, line, out = text.split(), "", []
    for w in words:
        t = (line + " " + w).strip()
        if c.stringWidth(t, font, size) > width and line:
            out.append(line); line = w
        else:
            line = t
    if line: out.append(line)
    return out

class Page:
    def __init__(self, c, header, title=None):
        self.c, self.col, self.y = c, 0, None
        c.setFont("Helvetica", 8); c.drawString(50, H - 45, header); c.drawRightString(W - 50, H - 45, "Edition May 2026")
        top = 95
        if title:
            c.setFont("Helvetica-Bold", 20); c.drawString(50, H - 90, title); top = 120
        self.top = top; self.y = top
    def need(self, n):
        if self.y + n * LEAD > 770:
            if self.col == 0: self.col, self.y = 1, self.top
            else: return False
        return True
    def line(self, txt, font="Helvetica", size=9, indent=0):
        self.c.setFont(font, size)
        self.c.drawString(COLS[self.col] + indent, H - self.y, txt)
        self.y += LEAD
    def gap(self): self.y += LEAD * 0.8

def section(c, header, title, items):
    pg = Page(c, header, title)
    for kind, text in items:
        if kind == "newpage":
            c.showPage(); pg = Page(c, header); continue
        if kind == "H":
            pg.gap(); pg.need(2); pg.line(text, "Helvetica-Bold", 10)
        elif kind == "S":
            pg.need(2); pg.line(text, "Helvetica-Bold", 9)
        elif kind == "P":
            lines = wrap(c, text, "Helvetica", 9, COLW)
            pg.need(len(lines))
            for l in lines: pg.line(l)
            pg.gap()
        elif kind == "B":
            lines = wrap(c, text, "Helvetica", 9, COLW - 12)
            pg.need(len(lines))
            pg.line("\u2013 " + lines[0])
            for l in lines[1:]: pg.line(l, indent=10)
    c.showPage()

LONG = ("Turning is the exercise in which trainees most often learn to coordinate aileron and rudder, "
        "and a little time spent on the ground explaining the forces involved saves a great deal of time in the air. ")
items = [
  ("H", "INTRODUCTION"),
  ("P", "This chapter deals with turning the glider safely. " + LONG),
  ("P", "Lookout before and during every turn is essential."),
  ("H", "THEORY BRIEFING"),
  ("S", "(i) Forces in the turn"),
  ("P", LONG + LONG),
  ("S", "(ii) Adverse yaw"),
  ("P", "When the ailerons are applied the down-going aileron produces more drag. " + LONG),
  ("B", "Use rudder in the same direction as aileron."),
  ("B", "Keep the string straight throughout the turn, including the roll out."),
  ("B", "Use rudder in the same direction as aileron."),
  ("newpage", ""),
  ("H", "AIR EXERCISE BRIEFING"),
  ("P", "Brief the trainee on the HASSELL check and lookout."),
  ("H", "TEM"),
  ("S", "Threats: Mitigation"),
  ("P", "Other traffic in the circuit area. Keep a good lookout."),
  ("H", "EXERCISE DEMONSTRATION"),
  ("B", "Lookout."),
  ("B", "Roll into a 30 degree banked turn using coordinated aileron and rudder."),
  ("H", "TRAINEE ATTEMPT"),
  ("P", "The trainee flies a series of turns in each direction."),
  ("H", "DE-BRIEFING"),
  ("P", "Review the use of rudder."),
  ("H", "COMMON DIFFICULTIES"),
  ("P", "Failure to look out before turning. " + LONG),
]
patter = [
  ("H", "TURNING EX 8"),
  ("P", "Look around, the area is clear."),
  ("P", "Roll on bank with aileron and rudder together."),
  ("H", "STALLING EX 9"),
  ("P", "Look around, the area is clear."),
]
ref = [
  ("H", "INTRODUCTION"),
  ("P", "Lookout is the single most important skill in gliding."),
  ("B", "Scan the whole sky."),
]
if len(sys.argv) > 2 and sys.argv[2] == "v2":
    # the "next BGA edition": one paragraph reworded, one added, one removed
    items = [(k, t.replace("Lookout before and during every turn is essential.",
                          "Lookout before and during every turn is essential, and must be taught from the first flight."))
             for k, t in items if t != "Review the use of rudder."]
    i = items.index(("P", "The trainee flies a series of turns in each direction."))
    items.insert(i + 1, ("P", "Include turns onto a ground feature as the trainee progresses."))
    items = [(k, t.replace("Other traffic in the circuit area. Keep a good lookout.",
                          "Other traffic in the circuit area. Keep a very good lookout.")) for k, t in items]
c = canvas.Canvas(sys.argv[1], pagesize=A4)
section(c, "D - Lookout", "D – LOOKOUT", ref)
section(c, "8 - Turning", "8 – TURNING", items)
section(c, "N - Patter notes", "N – PATTER NOTES", patter)
c.save()
