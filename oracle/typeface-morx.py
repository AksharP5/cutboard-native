# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.60.1", "uharfbuzz==0.53.7"]
# ///
"""Small fonts with random `morx` tables and what HarfBuzz makes of random text in them, for
`app/typeface/shaping_tests.blood`.

Run: uv run oracle/typeface-morx.py [OUT COUNT SEED [FONT...]]; with fonts, those are used instead of random ones."""
import io
import json
import random
import struct
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.DefaultTable import DefaultTable
from fontTools.ttLib.ttCollection import TTCollection

root = Path(__file__).parent.parent
args = sys.argv[1:]
target = Path(args[0]) if args else root / "app/typeface/fixtures/morx.json"
count = int(args[1]) if args else 60
random.seed(int(args[2]) if args else 2)
GLYPHS = 24
NONE = 0xFFFF


def u16(*values):
    return struct.pack(f">{len(values)}H", *values)


def u32(*values):
    return struct.pack(f">{len(values)}I", *values)


def search_header(size, n):
    power = 1 << (n.bit_length() - 1) if n else 0
    return u16(size, n, size * power, max(n.bit_length() - 1, 0), size * (n - power))


def lookup(values):
    """A lookup table for a dictionary of glyph to value, in a random format that can hold it."""
    glyphs = sorted(values)
    form = random.choice([0, 2, 4, 6, 8])
    if form == 0:
        return u16(0, *(values.get(g, g if values.get("glyphs") else 1) for g in range(GLYPHS)))
    if form == 8:
        first, last = glyphs[0], glyphs[-1]
        return u16(8, first, last - first + 1, *(values.get(g, 1) for g in range(first, last + 1)))
    end = u16(*[NONE] * (2 if form == 6 else 3))
    if form == 6:
        return u16(6) + search_header(4, len(glyphs)) + b"".join(u16(g, values[g]) for g in glyphs) + end
    runs = []
    for g in glyphs:
        if runs and runs[-1][1] == g - 1 and (form == 4 or values[runs[-1][0]] == values[g]):
            runs[-1][1] = g
        else:
            runs.append([g, g])
    if form == 2:
        return u16(2) + search_header(6, len(runs)) + b"".join(u16(b, a, values[a]) for a, b in runs) + end
    at, segments, data = 12 + 6 * len(runs) + 6, b"", b""
    for a, b in runs:
        segments += u16(b, a, at + len(data))
        data += u16(*(values[g] for g in range(a, b + 1)))
    return u16(4) + search_header(6, len(runs)) + segments + end + data


def some_glyph():
    return NONE if random.random() < 0.06 else random.randrange(GLYPHS)


def replacements():
    return lookup({g: some_glyph() for g in random.sample(range(1, GLYPHS), random.randint(1, 12))})


def chance(p):
    return random.random() < p


def machine(kind):
    classes = random.randint(4, 8)
    states, entries = random.randint(2, 5), random.randint(3, 14)
    class_table = lookup({g: random.randrange(4, classes) if classes > 4 else 1 for g in random.sample(range(1, GLYPHS), random.randint(4, 16))})
    rows = []
    n_tables = random.randint(1, 4)
    for i in range(entries):
        # Staying on a glyph leads to the last state, which always moves on, or the text would never end.
        stay = 0x4000 if i % 5 == 4 else 0
        state = states - 1 if stay else random.randrange(states)
        mark = 0x8000 if chance(0.45) else 0
        if kind == 0:
            row = u16(state, mark | stay | (0x2000 if chance(0.5) else 0) | (random.randrange(16) if chance(0.6) else 0))
        elif kind == 1:
            pick = lambda: random.randrange(n_tables) if chance(0.4) else NONE
            row = u16(state, mark | stay, pick(), pick())
        elif kind == 2:
            row = u16(state, mark | stay | (0x2000 if chance(0.4) else 0), random.randrange(6))
        else:
            pick = lambda: random.randrange(20) if chance(0.35) else NONE
            row = u16(state, mark | stay | random.randrange(4) << 10 | random.randrange(4) << 5 | random.randrange(4), pick(), pick())
        rows.append(row)
    moving = [i for i in range(entries) if i % 5 != 4]
    # The end of the text and glyphs without a class do nothing at first: whether HarfBuzz even starts a machine for
    # them depends on what the text held before.
    rows[0] = {0: u16(0, 0), 1: u16(0, 0, NONE, NONE), 2: u16(0, 0, 0), 5: u16(0, 0, NONE, NONE)}[kind]
    state_table = u16(*(0 if state == 0 and column < 2 else random.choice(range(entries) if state < states - 1 else moving)
                        for state in range(states) for column in range(classes)))
    if kind == 1:
        tables = [replacements() for _ in range(n_tables)]
        offsets, data = [], b""
        for table in tables:
            offsets.append(4 * n_tables + len(data))
            data += table + (b"\0\0" if len(table) % 4 else b"")
        tail = [u32(*offsets) + data]
    elif kind == 2:
        actions = [random.randrange(-3, 4) & 0x3FFFFFFF | (0x80000000 if chance(0.35) else 0) | (0x40000000 if chance(0.25) else 0) for _ in range(12)]
        actions[-1] |= 0x80000000
        tail = [u32(*actions), u16(*(random.randrange(5) for _ in range(GLYPHS + 6))), u16(*(some_glyph() for _ in range(64)))]
    elif kind == 5:
        tail = [u16(*(random.randrange(GLYPHS) for _ in range(24)))]
    else:
        tail = []
    parts, at, body, offsets = [class_table, state_table, b"".join(rows), *tail], 16 + 4 * len(tail), b"", []
    for part in parts:
        offsets.append(at + len(body))
        body += part + b"\0" * (-len(part) % 4)
    return u32(classes, *offsets) + body


def morx():
    chains = b""
    chain_count = random.randint(1, 2)
    for _ in range(chain_count):
        subtables, n = b"", random.randint(1, 3)
        for _ in range(n):
            kind = random.choice([0, 1, 1, 2, 2, 4, 5, 5])
            data = replacements() if kind == 4 else machine(kind)
            data += b"\0" * (-len(data) % 4)
            coverage = random.choice([0, 0, 1, 2, 4, 5, 2]) << 28 | (8 << 28 if chance(0.05) else 0) | kind
            subtables += u32(12 + len(data), coverage, random.choice([1, 1, 1, 3, 2])) + data
        chains += u32(1, 16 + 12 + len(subtables), 1, n) + u16(1, 2) + u32(2, NONE) + subtables
    return u16(2, 0) + u32(chain_count) + chains


def random_font():
    names = [".notdef"] + [f"g{i}" for i in range(1, GLYPHS)]
    builder = FontBuilder(1000)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({**{0x40 + i: names[i] for i in range(1, 20)}, 0x301: "g20", 0x323: "g21", 0x20: "g22", 0x628: "g3", 0x645: "g4"})
    outlines = {}
    for i, name in enumerate(names):
        pen = TTGlyphPen(None)
        for step in [(20, 0), (20, 300 + 10 * i), (200 + 9 * i, 0)]:
            (pen.lineTo if pen.points else pen.moveTo)(step)
        pen.closePath()
        outlines[name] = pen.glyph()
    builder.setupGlyf(outlines)
    builder.setupHorizontalMetrics({name: (400 + 7 * i, 20) for i, name in enumerate(names)})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    table = DefaultTable("morx")
    table.data = morx()
    builder.font["morx"] = table
    if chance(0.3):
        from fontTools.ttLib import newTable
        from fontTools.ttLib.tables import otTables as ot
        gdef = newTable("GDEF")
        gdef.table = ot.GDEF()
        gdef.table.Version = 0x00010000
        gdef.table.GlyphClassDef = ot.GlyphClassDef()
        gdef.table.GlyphClassDef.classDefs = {name: random.randint(1, 3) for name in random.sample(names, 10)}
        for field in ["AttachList", "LigCaretList", "MarkAttachClassDef"]:
            setattr(gdef.table, field, None)
        builder.font["GDEF"] = gdef
    return builder.font


def shape(font, script, rtl, text):
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.script, buffer.direction, buffer.language = script, "rtl" if rtl else "ltr", "en"
    try:
        hb.shape(font, buffer)
    except MemoryError:
        return None
    ends = [0]
    for char in text:
        ends.append(ends[-1] + len(char.encode()))
    return [[info.codepoint, ends[info.cluster], pos.x_advance, pos.x_offset, pos.y_offset]
            for info, pos in zip(buffer.glyph_infos, buffer.glyph_positions)]


def group(path, index, chars, script, rtl, n):
    font = hb.Font(hb.Face(hb.Blob.from_file_path(str(path)), index))
    texts = {"".join(random.choice(chars) for _ in range(random.randint(1, 9))) for _ in range(n)}
    # A machine that goes on inserting is stopped elsewhere than HarfBuzz stops it.
    shaped = [[text, shape(font, script, rtl, text)] for text in sorted(texts)]
    name = str(path.relative_to(root)) if path.is_relative_to(root) else str(path)
    return {"font": name, "index": index, "script": script, "rtl": rtl,
            "cases": [case for case in shaped if case[1] and len(case[1]) < 100]}


groups = []
if args[3:]:
    for name in args[3:]:
        chars = [chr(c) for c in TTFont(name).getBestCmap()]
        groups += [group(Path(name), 0, chars, "Latn", rtl, count) for rtl in (False, True)]
else:
    collection = TTCollection()
    for _ in range(count):
        data = io.BytesIO()
        random_font().save(data)
        collection.fonts.append(TTFont(data))
    path = target.with_name("morx.ttc")
    collection.save(path, shareTables=True)
    latin, arabic = [chr(0x40 + i) for i in range(1, 20)] * 2 + list("\u0301\u0323 "), list("\u0628\u0645\u0301\u0323\u0628\u0645")
    for i in range(count):
        groups.append(group(path, i, latin, "Latn", i % 3 == 0, 24))
        if i % 5 == 0:
            groups.append(group(path, i, arabic, "Arab", True, 10))
target.write_text(json.dumps(groups, ensure_ascii=False, separators=(",", ":")) + "\n")
print(hb.version_string(), sum(len(g["cases"]) for g in groups), "cases", target.stat().st_size, "bytes")
