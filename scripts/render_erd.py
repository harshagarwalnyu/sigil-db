"""Render the final ERD to docs/final-erd.pdf and docs/final-erd.png. Requires pymupdf.

The 13 Milestone 3 relations come from the captured schema (report-evidence/schema-metadata.json);
the 4 platform relations added in Milestone 4 are listed below from sql/01_create/6_app_user.sql
and 7_platform.sql.
"""
import json
import math
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
metadata = json.loads((ROOT / "report-evidence/schema-metadata.json").read_text())
metadata.update({
    "APP_USER": {"columns": [
        ["user_id", "int", "PRI", "NO"], ["username", "varchar", "UNI", "NO"], ["password_hash", "char", "", "NO"],
        ["role", "varchar", "", "NO"], ["student_id", "int", "UNI", "YES"], ["instructor_id", "int", "UNI", "YES"],
        ["university_id", "int", "", "YES"], ["created_at", "datetime", "", "NO"], ["last_login_at", "datetime", "", "YES"],
        ["failed_logins", "int", "", "NO"], ["locked_until", "datetime", "", "YES"]],
        "foreign_keys": [["student_id", "STUDENT", "student_id"], ["instructor_id", "INSTRUCTOR", "instructor_id"],
                         ["university_id", "UNIVERSITY", "university_id"]]},
    "AUDIT_LOG": {"columns": [
        ["audit_id", "bigint", "PRI", "NO"], ["occurred_at", "datetime", "", "NO"], ["actor_user_id", "int", "", "YES"],
        ["action", "varchar", "", "NO"], ["entity", "varchar", "", "NO"], ["entity_id", "int", "", "YES"],
        ["detail", "json", "", "YES"]], "foreign_keys": []},
    "PROOF_VIEW": {"columns": [
        ["view_id", "bigint", "PRI", "NO"], ["proof_id", "int", "", "NO"], ["viewed_at", "datetime", "", "NO"],
        ["outcome", "varchar", "", "NO"]], "foreign_keys": [["proof_id", "DISCLOSURE_PROOF", "proof_id"]]},
    "NOTIFICATION": {"columns": [
        ["notification_id", "bigint", "PRI", "NO"], ["student_id", "int", "", "NO"], ["grade_id", "int", "", "NO"],
        ["kind", "varchar", "", "NO"], ["created_at", "datetime", "", "NO"], ["read_at", "datetime", "", "YES"],
        ["sent_at", "datetime", "", "YES"], ["channel", "varchar", "", "YES"]],
        "foreign_keys": [["student_id", "STUDENT", "student_id"], ["grade_id", "GRADE", "grade_id"]]},
})

WIDTH, HEIGHT = 1684, 1250
NEW = {"APP_USER", "AUDIT_LOG", "PROOF_VIEW", "NOTIFICATION"}
positions = {
    "UNIVERSITY": (0, 0), "INSTRUCTOR": (1, 0), "COURSE": (2, 0), "STUDENT": (3, 0),
    "MERKLE_CHECKPOINT": (0, 1), "GRADE": (1, 1), "ENROLLMENT": (2, 1), "STUDENT_PHONE": (3, 1),
    "VERIFIER": (0, 2), "DISCLOSURE_PROOF": (1, 2), "DISCLOSED_GRADE": (2, 2), "GRADE_DRAFT": (3, 2),
    "PROOF_VIEW": (0, 3), "CORRECTION_REQUEST": (1, 3), "NOTIFICATION": (2, 3), "APP_USER": (3, 3),
    "AUDIT_LOG": (0, 4),
}
ROW_TOP = [95, 360, 625, 890, 1100]
box_width = (WIDTH - 150) / 4
boxes = {}  # name -> (x, top, w, h), y grows downwards
for name, (col, row) in positions.items():
    boxes[name] = (30 + col * (box_width + 30), ROW_TOP[row], box_width, 35 + len(metadata[name]["columns"]) * 12)

doc = pymupdf.open()
page = doc.new_page(width=WIDTH, height=HEIGHT)
INK, LINE, LABEL, HEAD, NEWHEAD = (0.06, 0.17, 0.25), (0.55, 0.6, 0.64), (0.27, 0.34, 0.4), (0.9, 0.93, 0.96), (0.99, 0.94, 0.82)


def text(x, y, s, size, font="helv", color=INK):
    page.insert_text((x, y), s, fontsize=size, fontname=font, color=color)


def anchor(name, other):
    x, y, w, h = boxes[name]
    cx, cy = x + w / 2, y + h / 2
    ox, oy, ow, oh = boxes[other]
    dx, dy = ox + ow / 2 - cx, oy + oh / 2 - cy
    scale = min((w / 2) / abs(dx) if dx else math.inf, (h / 2) / abs(dy) if dy else math.inf)
    return cx + dx * scale, cy + dy * scale


def unit(p, q):
    dx, dy = q[0] - p[0], q[1] - p[1]
    length = math.hypot(dx, dy)
    return dx / length, dy / length


def right_margin_route(parent, child):
    """Path from the parent's right side down the page margin to the child's right side,
    for two relations in the same column with other boxes between them."""
    px, py, pw, ph = boxes[parent]
    cx, cy, cw, ch = boxes[child]
    gutter = WIDTH - 12
    return [(px + pw, py + ph / 2), (gutter, py + ph / 2), (gutter, cy + ch / 2), (cx + cw, cy + ch / 2)]


def edge(parent, child, card="0..N", pcard="1", route=None):
    pts = route or [anchor(parent, child), anchor(child, parent)]
    for p, q in zip(pts, pts[1:]):
        page.draw_line(p, q, color=LINE, width=1)
    a, b = pts[0], pts[-1]
    ax, ay = unit(a, pts[1])
    ux, uy = unit(pts[-2], b)
    # Short crossbar at the parent end, crow's foot at a "many" child end.
    page.draw_line((a[0] - ay * 5, a[1] + ax * 5), (a[0] + ay * 5, a[1] - ax * 5), color=LINE, width=1)
    if "N" in card:
        for off in (-5, 0, 5):
            page.draw_line(b, (b[0] - ux * 13 + uy * off, b[1] - uy * 13 - ux * off), color=LINE, width=1)
    if route:  # labels sit just outside the boxes, beside the line
        text(a[0] + 2, a[1] - 4, pcard, 8, "hebo", LABEL)
        text(b[0] + 2, b[1] - 4, card, 8, "hebo", LABEL)
    else:
        text(a[0] + ax * 14 + 3, a[1] + ay * 14 - 3, pcard, 8, "hebo", LABEL)
        text(b[0] - ux * 35 + 3, b[1] - uy * 35 - 3, card, 8, "hebo", LABEL)


text(30, 35, "Sigil: final entity-relationship diagram (Milestone 4)", 22, "hebo")
text(30, 57, "17 stored relations: 13 from Milestone 3 plus 4 platform relations added in Milestone 4 (yellow headers). "
     "COURSE derives its university through INSTRUCTOR; COURSE_CONTEXT is a view.", 11)

for parent, child, card, *rest in [
    ("UNIVERSITY", "INSTRUCTOR", "0..N"), ("UNIVERSITY", "STUDENT", "0..N"),
    ("UNIVERSITY", "MERKLE_CHECKPOINT", "0..N"), ("INSTRUCTOR", "COURSE", "0..N"),
    ("STUDENT", "STUDENT_PHONE", "0..N"), ("STUDENT", "ENROLLMENT", "0..N"),
    ("COURSE", "ENROLLMENT", "0..N"), ("ENROLLMENT", "GRADE_DRAFT", "0..1"),
    ("STUDENT", "GRADE", "0..N"), ("COURSE", "GRADE", "0..N"),
    ("MERKLE_CHECKPOINT", "GRADE", "1..N"), ("STUDENT", "DISCLOSURE_PROOF", "0..N"),
    ("VERIFIER", "DISCLOSURE_PROOF", "0..N"), ("DISCLOSURE_PROOF", "DISCLOSED_GRADE", "1..N"),
    ("GRADE", "DISCLOSED_GRADE", "0..N"), ("GRADE", "CORRECTION_REQUEST", "0..N"),
    ("INSTRUCTOR", "CORRECTION_REQUEST", "0..N"),
    # Milestone 4 platform relations
    ("DISCLOSURE_PROOF", "PROOF_VIEW", "0..N"), ("GRADE", "NOTIFICATION", "0..N"),
    # Each APP_USER references only one of STUDENT, INSTRUCTOR or UNIVERSITY, so the parent end is optional.
    ("STUDENT", "NOTIFICATION", "0..N"), ("STUDENT", "APP_USER", "0..1", "0..1", right_margin_route("STUDENT", "APP_USER")),
    ("INSTRUCTOR", "APP_USER", "0..1", "0..1"), ("UNIVERSITY", "APP_USER", "0..N", "0..1"),
]:
    edge(parent, child, card, *rest)

for name, (x, y, w, h) in boxes.items():
    page.draw_rect(pymupdf.Rect(x, y, x + w, y + h), color=(0.2, 0.29, 0.37), fill=(1, 1, 1), width=1, radius=0.02)
    page.draw_rect(pymupdf.Rect(x + 0.5, y + 0.5, x + w - 0.5, y + 25), color=None, fill=NEWHEAD if name in NEW else HEAD)
    text(x + 9, y + 17, name, 12, "hebo")
    fks = {fk[0] for fk in metadata[name]["foreign_keys"]}
    for i, (field, kind, key, nullable) in enumerate(metadata[name]["columns"]):
        tags = (" PK" if key == "PRI" else "") + (" FK" if field in fks else "")
        text(x + 9, y + 40 + i * 12, f"{field}: {kind}{tags}" + (" ?" if nullable == "YES" else ""), 9, "cour")

notes = ["PK = primary key; FK = foreign key; ? = nullable. Yellow header = added in Milestone 4.",
         "GRADE self-reference: a grade supersedes zero or one prior grade; each prior grade has at most one successor.",
         "CORRECTION_REQUEST.approved_grade_id: optional, unique reference to GRADE.",
         "A valid proof and a published checkpoint each require at least one grade.",
         "APP_USER links each login to exactly one STUDENT, INSTRUCTOR or (registrar) UNIVERSITY.",
         "AUDIT_LOG.actor_user_id records the APP_USER who made a change (no FK, so the log outlives deleted users).",
         "PROOF_VIEW logs each opening of a proof link; NOTIFICATION tells a student a grade was published or corrected."]
for i, line in enumerate(notes):
    text(30 + box_width + 30, 1105 + i * 18, line, 11)

doc.set_metadata({"title": "Sigil - Final ERD - Milestone 4"})
doc.save(ROOT / "docs/final-erd.pdf")
page.get_pixmap(dpi=110).save(ROOT / "docs/final-erd.png")
print("Rendered docs/final-erd.pdf and docs/final-erd.png")
