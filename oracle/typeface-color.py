# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.60.1", "pillow==11.3.0"]
# ///
"""Small color fonts of every kind for `app/typeface/color_tests.blood`, drawn by Chromium in `typeface-color.ts`.
Run: uv run oracle/typeface-color.py <NotoColorEmoji.ttf>"""
import io
import json
import sys
from math import cos, pi, sin
from pathlib import Path

from fontTools import subset
from fontTools.colorLib import builder
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables.otTables import CompositeMode, ExtendMode, PaintFormat as F
from fontTools.ttLib.tables.sbixGlyph import Glyph as SbixGlyph
from fontTools.ttLib.tables.sbixStrike import Strike
from PIL import Image, ImageDraw

out = Path(__file__).parent.parent / "app/typeface/fixtures/color"
out.mkdir(exist_ok=True)


def emoji(source):
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = []
    options.notdef_outline = False
    font = subset.load_font(source, options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text="😀👍🏽🇺🇸❤️")
    subsetter.subset(font)
    subset.save_font(font, out / "NotoColorEmoji.ttf", options)


def polygon(points):
    pen = TTGlyphPen(None)
    pen.moveTo(points[0])
    for p in points[1:]:
        pen.lineTo(p)
    pen.closePath()
    return pen.glyph()


def circle(x, y, r):
    pen = TTGlyphPen(None)
    k = r / cos(pi / 8)
    pen.moveTo((x + r, y))
    for i in range(8):
        a, b = (2 * i + 1) * pi / 8, (2 * i + 2) * pi / 8
        pen.qCurveTo((round(x + k * cos(a)), round(y + k * sin(a))), (round(x + r * cos(b)), round(y + r * sin(b))))
    pen.closePath()
    return pen.glyph()


shapes = {
    ".notdef": polygon([(0, 0), (0, 10), (10, 10)]),
    "box": polygon([(100, -100), (100, 800), (900, 800), (900, -100)]),
    "low": polygon([(100, -100), (100, 500), (600, 500), (600, -100)]),
    "high": polygon([(350, 200), (350, 800), (900, 800), (900, 200)]),
    "disc": circle(500, 350, 400),
    "star": polygon([(500 + r * sin(i * pi / 5), 350 + r * cos(i * pi / 5)) for i in range(10) for r in [420 if i % 2 == 0 else 170]]),
}
palette = [(0.9, 0.1, 0.1, 1.0), (0.1, 0.5, 0.95, 1.0), (1.0, 0.85, 0.1, 1.0), (0.1, 0.7, 0.3, 0.6), (0.3, 0.1, 0.5, 1.0), (0.0, 0.0, 0.0, 0.0)]


def base_font(names):
    font = FontBuilder(1000, isTTF=True)
    order = [*shapes, *names]
    font.setupGlyphOrder(order)
    font.setupCharacterMap({0xE000 + i: name for i, name in enumerate(names)})
    # A color glyph's own outline is what a browser that knows no colors shows.
    font.setupGlyf({**shapes, **{name: polygon([(125, 125), (500, 700), (875, 125)]) for name in names}})
    font.setupHorizontalMetrics({name: (1000, 0 if name == ".notdef" else 125 if name in names else 100) for name in order})
    font.setupHorizontalHeader(ascent=800, descent=-200)
    font.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    font.setupPost(keepGlyphNames=False)
    font.setupNameTable({"familyName": "Color", "styleName": "Regular"})
    return font


def layers():
    glyphs = {
        "one": [("box", 1), ("disc", 2), ("star", 0)],
        "two": [("low", 3), ("high", 3), ("star", 0xFFFF)],
        "three": [("disc", 5), ("star", 4)],
    }
    font = base_font([*glyphs, "plain"])
    font.setupCOLR(glyphs, version=0)
    font.setupCPAL([palette, [(0, 0, 0, 1)] * len(palette)])
    font.save(out / "layers.ttf")


def line(*stops, extend="PAD"):
    return {"Extend": ExtendMode[extend], "ColorStop": [{"StopOffset": at, "PaletteIndex": color, "Alpha": alpha} for at, color, alpha in stops]}


def solid(color, alpha=1.0):
    return {"Format": F.PaintSolid, "PaletteIndex": color, "Alpha": alpha}


def glyph(name, paint):
    return {"Format": F.PaintGlyph, "Glyph": name, "Paint": paint}


def layer(*paints):
    return {"Format": F.PaintColrLayers, "Layers": list(paints)}


def linear(x0, y0, x1, y1, x2, y2, stops):
    return {"Format": F.PaintLinearGradient, "ColorLine": stops, "x0": x0, "y0": y0, "x1": x1, "y1": y1, "x2": x2, "y2": y2}


def radial(x0, y0, r0, x1, y1, r1, stops):
    return {"Format": F.PaintRadialGradient, "ColorLine": stops, "x0": x0, "y0": y0, "r0": r0, "x1": x1, "y1": y1, "r1": r1}


def sweep(x, y, start, end, stops):
    return {"Format": F.PaintSweepGradient, "ColorLine": stops, "centerX": x, "centerY": y, "startAngle": start, "endAngle": end}


def moved(kind, paint, **values):
    return {"Format": F[kind], "Paint": paint, **values}


def paints():
    three = [(0.0, 0, 1.0), (0.5, 2, 1.0), (1.0, 1, 1.0)]
    clear = [(0.0, 0, 1.0), (1.0, 1, 0.0)]
    inner = [(0.2, 0, 1.0), (0.2, 4, 1.0), (0.6, 2, 0.5), (0.8, 1, 1.0)]
    star = glyph("star", solid(0))
    glyphs = {"solid": glyph("disc", solid(1)), "faint": layer(glyph("box", solid(2)), glyph("disc", solid(0xFFFF, 0.5)))}
    for extend in ["PAD", "REPEAT", "REFLECT"]:
        name = extend.lower()
        glyphs[f"linear_{name}"] = glyph("box", linear(300, 0, 700, 0, 300, 500, line(*three, extend=extend)))
        glyphs[f"linear_skewed_{name}"] = glyph("box", linear(200, 100, 600, 300, 400, 600, line(*inner, extend=extend)))
        glyphs[f"radial_{name}"] = glyph("box", radial(500, 350, 0, 500, 350, 250, line(*three, extend=extend)))
        glyphs[f"radial_focal_{name}"] = glyph("box", radial(400, 300, 50, 550, 400, 300, line(*inner, extend=extend)))
        glyphs[f"radial_cone_{name}"] = glyph("box", radial(300, 350, 80, 650, 350, 160, line(*three, extend=extend)))
        glyphs[f"radial_equal_{name}"] = glyph("box", radial(300, 250, 150, 600, 450, 150, line(*three, extend=extend)))
        glyphs[f"radial_inward_{name}"] = glyph("box", radial(500, 350, 350, 480, 330, 100, line(*inner, extend=extend)))
        glyphs[f"sweep_{name}"] = glyph("disc", sweep(500, 350, 0, 360, line(*three, extend=extend)))
        glyphs[f"sweep_part_{name}"] = glyph("disc", sweep(450, 300, 45, 135, line(*inner, extend=extend)))
        glyphs[f"sweep_back_{name}"] = glyph("disc", sweep(500, 350, 270, 90, line(*three, extend=extend)))
    glyphs["linear_clear"] = glyph("box", linear(100, 0, 900, 0, 100, 500, line(*clear)))
    glyphs["linear_foreground"] = glyph("box", linear(100, 0, 900, 0, 100, 500, line((0.0, 0xFFFF, 1.0), (1.0, 2, 1.0))))
    glyphs["transform"] = moved("PaintTransform", star, Transform=(0.8, 0.3, -0.2, 0.7, 150, -20))
    glyphs["translate"] = moved("PaintTranslate", star, dx=80, dy=-60)
    glyphs["scale"] = moved("PaintScale", star, scaleX=0.9, scaleY=0.6)
    glyphs["scale_about"] = moved("PaintScaleAroundCenter", star, scaleX=-0.6, scaleY=1.1, centerX=400, centerY=300)
    glyphs["scale_even"] = moved("PaintScaleUniform", star, scale=0.7)
    glyphs["scale_even_about"] = moved("PaintScaleUniformAroundCenter", star, scale=0.5, centerX=600, centerY=300)
    glyphs["rotate"] = moved("PaintRotate", star, angle=12)
    glyphs["rotate_about"] = moved("PaintRotateAroundCenter", star, angle=100, centerX=500, centerY=350)
    glyphs["skew"] = moved("PaintSkew", star, xSkewAngle=15, ySkewAngle=-8)
    glyphs["skew_about"] = moved("PaintSkewAroundCenter", star, xSkewAngle=-25, ySkewAngle=10, centerX=500, centerY=350)
    glyphs["turned_gradient"] = glyph("box", moved("PaintRotateAroundCenter", moved("PaintScaleAroundCenter", radial(500, 350, 0, 500, 350, 300, line(*three)), scaleX=1.2, scaleY=0.4, centerX=500, centerY=350), angle=30, centerX=500, centerY=350))
    glyphs["clipped"] = glyph("disc", glyph("high", layer(glyph("star", solid(2)), glyph("low", solid(0)))))
    glyphs["other_glyph"] = layer(glyph("box", solid(4)), moved("PaintScaleUniformAroundCenter", {"Format": F.PaintColrGlyph, "Glyph": "sweep_pad"}, scale=0.6, centerX=500, centerY=350))
    for mode in CompositeMode:
        below = layer(glyph("low", linear(100, 0, 600, 0, 100, 500, line((0.0, 1, 1.0), (1.0, 2, 1.0)))), glyph("star", solid(4, 0.5)))
        above = glyph("high", linear(350, 200, 900, 800, 100, 900, line((0.0, 0, 1.0), (0.6, 3, 1.0), (1.0, 2, 0.2))))
        glyphs[f"mode_{mode.name.lower()}"] = {"Format": F.PaintComposite, "SourcePaint": above, "CompositeMode": mode, "BackdropPaint": below}
    font = base_font([*glyphs, "plain"])
    # Some without a box, to be measured, and one with a box that cuts it off.
    boxes = {name: (100, -100, 900, 800) for i, name in enumerate(glyphs) if i % 3}
    boxes["sweep_pad"] = (200, 0, 700, 650)
    order = {name: i for i, name in enumerate(font.font.getGlyphOrder())}
    font.font["COLR"] = builder.buildCOLR(glyphs, version=1, glyphMap=order, clipBoxes=boxes)
    font.setupCPAL([palette])
    font.save(out / "paints.ttf")
    return [*glyphs, "plain"]


def picture(size, color, kind):
    image = Image.new("RGBA" if kind == "PNG" else "RGB", (size, size - 4), (0, 0, 0, 0) if kind == "PNG" else (255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.rectangle([size // 8, size // 8, size - size // 4, size // 2], fill=(*color, 200) if kind == "PNG" else color)
    draw.rectangle([size // 2, size // 3, size - 1, size - 5], fill=(20, 40, 220, 255) if kind == "PNG" else (20, 40, 220))
    data = io.BytesIO()
    image.save(data, kind, **({"quality": 95} if kind == "JPEG" else {}))
    return data.getvalue()


def strikes():
    names = ["picture", "same", "photo", "plain"]
    font = base_font(names)
    table = newTable("sbix")
    table.version, table.flags, table.numStrikes = 1, 1, 2
    table.strikes = {}
    for ppem in (32, 64):
        strike = Strike(ppem=ppem, resolution=72)
        for name in font.font.getGlyphOrder():
            strike.glyphs[name] = SbixGlyph(glyphName=name)
        strike.glyphs["picture"] = SbixGlyph(glyphName="picture", graphicType="png ", imageData=picture(ppem, (220, 40, 40), "PNG"), originOffsetX=3, originOffsetY=-6)
        strike.glyphs["same"] = SbixGlyph(glyphName="same", graphicType="dupe", referenceGlyphName="picture")
        strike.glyphs["photo"] = SbixGlyph(glyphName="photo", graphicType="jpg ", imageData=picture(ppem, (40, 180, 90), "JPEG"), originOffsetX=0, originOffsetY=0)
        table.strikes[ppem] = strike
    font.font["sbix"] = table
    font.save(out / "strikes.ttf")


emoji(sys.argv[1])
layers()
strikes()
(out / "paints.json").write_text(json.dumps(paints()))
for path in sorted(out.iterdir()):
    print(path.name, path.stat().st_size)
