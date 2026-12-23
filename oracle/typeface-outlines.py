# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools[woff]==4.60.1", "freetype-py==2.5.1"]
# ///
"""Sums over the curves of glyph outlines as FreeType reads them, for `app/typeface/outline_tests.blood`, and small
subsets of a CFF font to read them from. Run: uv run oracle/typeface-outlines.py <NotoSansCJK-Regular.ttc>"""
import json
import random
import sys
from pathlib import Path

import freetype
from fontTools import subset
from fontTools.cffLib.CFFToCFF2 import convertCFFToCFF2
from fontTools.ttLib import TTFont

root = Path(__file__).parent.parent
fixtures = root / "app/typeface/fixtures"


def sums(path, face, wanted):
    font = freetype.Face(str(path), index=face)
    # One font unit is one pixel, 64 of FreeType's.
    font.set_char_size(font.units_per_EM * 64)
    rows = []
    for i in wanted:
        font.load_glyph(i, freetype.FT_LOAD_NO_HINTING | freetype.FT_LOAD_NO_BITMAP)
        total = {"contours": 0, "edges": 0, "area": 0, "x": 0, "y": 0, "squares": 0}
        at = start = None

        def edge(*points):
            nonlocal at
            points = [(p.x / 64, p.y / 64) for p in points]
            if len(points) == 1 and points[0] == at:
                return
            total["edges"] += 1
            for x, y in points:
                total["area"] += at[0] * y - x * at[1]
                total["x"] += x
                total["y"] += y
                total["squares"] += x * x + 3 * y * y
                at = (x, y)

        def close():
            if start is not None:
                edge(start)

        def move(p, _):
            nonlocal at, start
            close()
            start = freetype.FT_Vector(p.x, p.y)
            at = (p.x / 64, p.y / 64)
            total["contours"] += 1

        font.glyph.outline.decompose(None, move_to=move, line_to=lambda p, _: edge(p), conic_to=lambda a, b, _: edge(a, b),
                                     cubic_to=lambda a, b, c, _: edge(a, b, c))
        close()
        rows.append([i, *(round(v, 3) for v in total.values())])
    return rows


random.seed(20261223)
out = []
for face in range(25):
    font = TTFont(root / "assets/fonts/bundled.ttc", fontNumber=face)
    composite = [i for i, name in enumerate(font.getGlyphOrder()) if font["glyf"][name].isComposite()]
    count = len(font.getGlyphOrder())
    wanted = {*random.sample(composite, min(60, len(composite))), *random.sample(range(count), min(120, count))}
    out.append({"font": "", "face": face, "glyphs": sums(root / "assets/fonts/bundled.ttc", face, sorted(wanted))})

for name in ("cff.otf", "cff2.otf"):
    options = subset.Options(desubroutinize=False, layout_features=[], name_IDs=[0], notdef_outline=True, hinting=True)
    font = TTFont(sys.argv[1], fontNumber=0)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text="Aag&@8%漢字鬱永国語한글あア々龍靐。「①㍿")
    subsetter.subset(font)
    for tag in ("VORG", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "DSIG"):
        if tag in font:
            del font[tag]
    if name == "cff2.otf":
        convertCFFToCFF2(font)
    font.save(fixtures / name)
    out.append({"font": name, "face": 0, "glyphs": sums(fixtures / name, 0, range(len(font.getGlyphOrder())))})
(fixtures / "outlines.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")
