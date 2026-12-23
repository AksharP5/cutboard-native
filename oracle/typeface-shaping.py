# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools[woff]==4.60.1", "uharfbuzz==0.53.7"]
# ///
"""Glyphs, clusters and positions HarfBuzz gives for scripts the bundled fonts don't have, for
`app/typeface/shaping_tests.blood`. Fonts are Noto's, cut down to the letters of the cases.

Run: uv run oracle/typeface-shaping.py [--full OUT COUNT] [SCRIPT...]; with --full, more cases over the whole system fonts."""
import json
import random
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools import subset
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._k_e_r_n import KernTable_format_0

root = Path(__file__).parent.parent
fixtures = root / "app/typeface/fixtures"
system = Path("/usr/share/fonts/noto")

# Font, script, right-to-left, blocks to draw random letters from (repeat to weigh), and words of the language.
SCRIPTS = {
    "arab": ("NotoSansArabic-Regular", True, [(0x621, 0x64A), (0x621, 0x64A), (0x64B, 0x65F), (0x660, 0x6D3), (0x200C, 0x200D)], "السلام عليكم مرحبا بالعالم اللغة العربية لا إله بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ محمد شُكْرًا ١٢٣ می‌خواهم گفتگو پاکستان ٹھیک ہے"),
    "naskh": ("NotoNaskhArabic-Regular", True, [(0x621, 0x64A), (0x64B, 0x655)], "السلام عليكم اللَّهِ لله لا لأ الإسلام"),
    "urdu": ("NotoNastaliqUrdu-Regular", True, [(0x621, 0x64A), (0x64B, 0x655), (0x679, 0x6D3)], "پاکستان زندہ باد ہے گفتگو نستعلیق کتاب"),
    "hebr": ("NotoSansHebrew-Regular", True, [(0x5D0, 0x5EA), (0x5D0, 0x5EA), (0x5B0, 0x5C7)], "שָׁלוֹם עולם בְּרֵאשִׁית בָּרָא אֱלֹהִים צה״ל יִשְׂרָאֵל לּוֹ"),
    "syrc": ("NotoSansSyriac-Regular", True, [(0x710, 0x72F), (0x710, 0x72F), (0x730, 0x74A)], "ܫܠܡܐ ܥܠܡܐ ܐܪܡܝܐ ܣܘܪܝܝܐ ܕܝܢ"),
    "nko": ("NotoSansNKo-Regular", True, [(0x7C0, 0x7E7), (0x7C0, 0x7E7), (0x7EB, 0x7F5)], "ߒߞߏ ߊߟߎ߬ ߣߌ߫ ߛߐ߲߬ߜߐߡߊ߬"),
    "thaa": ("NotoSansThaana-Regular", True, [(0x780, 0x7A5), (0x7A6, 0x7B0)], "ދިވެހި އައްސަލާމް"),
    "mong": ("NotoSansMongolian-Regular", False, [(0x1820, 0x1842), (0x1820, 0x1842), (0x180B, 0x180E)], "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ ᠰᠠᠶᠢᠨ ᠪᠠᠶᠢᠨ᠎ᠠ"),
    "thai": ("NotoSansThai-Regular", False, [(0xE01, 0xE2E), (0xE30, 0xE3A), (0xE40, 0xE4E)], "สวัสดี ภาษาไทย น้ำ กำ ที่นี่ ผู้ใหญ่ ปั้น ญู ฐุ"),
    "lao": ("NotoSansLao-Regular", False, [(0xE94, 0xEB9), (0xEC0, 0xECD)], "ສະບາຍດີ ພາສາລາວ ນ້ຳ"),
    "deva": ("NotoSansDevanagari-Regular", False, [(0x915, 0x939), (0x915, 0x939), (0x93C, 0x94D), (0x94D, 0x94D), (0x900, 0x914), (0x930, 0x930), (0x958, 0x961), (0x200C, 0x200D)], "नमस्ते दुनिया हिन्दी में लिखा है क्षत्रिय र्कि कर्म प्रार्थना विद्या श्री ज्ञान ट्रेन शक्ति सर्व्ह द्ध्र्य ड़ी क़ र्‍य रू हृदय"),
    "deva-serif": ("NotoSerifDevanagari-Regular", False, [(0x915, 0x939), (0x915, 0x939), (0x93C, 0x94D), (0x94D, 0x94D), (0x930, 0x930)], "नमस्ते क्षत्रिय र्कि कर्म प्रार्थना"),
    "beng": ("NotoSansBengali-Regular", False, [(0x995, 0x9B9), (0x9BC, 0x9CD), (0x9CD, 0x9CD), (0x9B0, 0x9B0), (0x985, 0x994), (0x9AF, 0x9AF), (0x200C, 0x200D)], "নমস্কার বাংলা ক্ষমা র্কি কো কৌ শ্রী জ্ঞান র্য র‍্য ৎ বিশ্ব ঙ্গ"),
    "guru": ("NotoSansGurmukhi-Regular", False, [(0xA15, 0xA39), (0xA3C, 0xA4D), (0xA4D, 0xA4D), (0xA70, 0xA75)], "ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਪੰਜਾਬੀ ਸਿੰਘ ਪ੍ਰੇਮ ਖ਼"),
    "gujr": ("NotoSansGujarati-Regular", False, [(0xA95, 0xAB9), (0xABC, 0xACD), (0xACD, 0xACD), (0xAB0, 0xAB0)], "નમસ્તે ગુજરાતી ક્ષ ર્કિ શ્રી જ્ઞાન પ્રેમ"),
    "orya": ("NotoSansOriya-Regular", False, [(0xB15, 0xB39), (0xB3C, 0xB4D), (0xB4D, 0xB4D), (0xB30, 0xB30), (0xB56, 0xB57)], "ନମସ୍କାର ଓଡ଼ିଆ କ୍ଷ ର୍କି କୋ କୌ ଶ୍ରୀ"),
    "taml": ("NotoSansTamil-Regular", False, [(0xB95, 0xBB9), (0xBBE, 0xBCD), (0xBCD, 0xBCD)], "வணக்கம் தமிழ் கொ கோ கௌ ஸ்ரீ க்ஷ கி கு"),
    "telu": ("NotoSansTelugu-Regular", False, [(0xC15, 0xC39), (0xC3E, 0xC4D), (0xC4D, 0xC4D), (0xC30, 0xC30), (0xC55, 0xC56)], "నమస్కారం తెలుగు క్ష ర్కి కై శ్రీ జ్ఞానం స్త్రీ"),
    "knda": ("NotoSansKannada-Regular", False, [(0xC95, 0xCB9), (0xCBC, 0xCCD), (0xCCD, 0xCCD), (0xCB0, 0xCB0), (0xCD5, 0xCD6)], "ನಮಸ್ಕಾರ ಕನ್ನಡ ಕ್ಷ ರ್ಕಿ ಕೊ ಕೋ ಕೈ ಶ್ರೀ ಜ್ಞಾನ"),
    "mlym": ("NotoSansMalayalam-Regular", False, [(0xD15, 0xD39), (0xD3E, 0xD4E), (0xD4D, 0xD4D), (0xD30, 0xD30), (0xD7A, 0xD7F)], "നമസ്കാരം മലയാളം ക്ഷ പ്ര കൊ കോ കൗ ശ്രീ ന്റെ സ്ത്രീ ൎക"),
    "sinh": ("NotoSansSinhala-Regular", False, [(0xD9A, 0xDC6), (0xDCA, 0xDDF), (0xDCA, 0xDCA), (0xDBB, 0xDBB), (0x200D, 0x200D)], "ආයුබෝවන් සිංහල ශ්‍රී ක්‍ය කො කෝ කෞ ර්‍ක ක්‍ර"),
    "khmr": ("NotoSansKhmer-Regular", False, [(0x1780, 0x17A2), (0x1780, 0x17A2), (0x17B6, 0x17D3), (0x17D2, 0x17D2), (0x179A, 0x179A), (0x200C, 0x200C)], "សួស្តី ភាសាខ្មែរ ក្រុម ព្រះ ស្ត្រី ខ្ញុំ កើ កៀ កោ ចំពោះ ប៉ាន់"),
    "mymr": ("NotoSansMyanmar-Regular", False, [(0x1000, 0x1021), (0x1000, 0x1021), (0x102B, 0x103E), (0x1039, 0x1039), (0x103A, 0x103A), (0x1031, 0x1031), (0x1050, 0x1074)], "မင်္ဂလာပါ မြန်မာ ကျွန်တော် ဗုဒ္ဓ ကြော ကွေး သ္မီး င်္က"),
    # Without GPOS, where marks are placed by the glyphs' boxes.
    "latn-bare": ("NotoSans-Regular", False, [(0x41, 0x5A), (0x61, 0x7A), (0x300, 0x36F), (0x300, 0x315), (0x200C, 0x200D)], "e\u0301 a\u0323\u0302 f\u0302 T\u0327\u0301 o\u0361o fi\u0301"),
    "arab-bare": ("NotoSansArabic-Regular", True, [(0x621, 0x64A), (0x64B, 0x65F), (0x644, 0x644), (0x622, 0x627), (0x200C, 0x200D)], "بِسْمِ اللَّهِ الرَّحْمَٰنِ لَا لِأَ لأَُ"),
    "hebr-bare": ("NotoSansHebrew-Regular", True, [(0x5D0, 0x5EA), (0x5B0, 0x5C7)], "שָׁלוֹם בְּרֵאשִׁית יִשְׂרָאֵל"),
}


def shape(font, script, rtl, text):
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.script, buffer.direction, buffer.language = script, "rtl" if rtl else "ltr", "en"
    hb.shape(font, buffer)
    ends = [0]
    for char in text:
        ends.append(ends[-1] + len(char.encode()))
    return [[info.codepoint, ends[info.cluster], pos.x_advance, pos.x_offset, pos.y_offset]
            for info, pos in zip(buffer.glyph_infos, buffer.glyph_positions)]


def add_kerning(font, texts):
    """A `kern` table with values for some pairs of the letters."""
    table = KernTable_format_0()
    table.coverage, table.tupleIndex, table.kernTable = 1, None, {}
    cmap = font.getBestCmap()
    letters = sorted({cmap[ord(c)] for text in texts for c in text if ord(c) in cmap and not 0x300 <= ord(c) < 0x370})
    for _ in range(200):
        table.kernTable[random.choice(letters), random.choice(letters)] = random.randint(-90, 90)
    font["kern"] = newTable("kern")
    font["kern"].version, font["kern"].kernTables = 0, [table]


def cases(key, count):
    random.seed(key)
    _, _, blocks, words = SCRIPTS[key]
    out = words.split()
    for _ in range(count):
        out.append("".join(chr(random.randint(*random.choice(blocks))) for _ in range(random.randint(1, 7))))
    return list(dict.fromkeys(out))


args = sys.argv[1:]
# With --reversed, right-to-left scripts laid out left to right and the others right to left.
reverse = "--reversed" in args
args = [arg for arg in args if arg != "--reversed"]
full = args[:1] == ["--full"]
target, count = (Path(args[1]), int(args[2])) if full else (fixtures / "shaping.json", 60)
wanted = args[3:] if full else args
result = []
for key, (name, rtl, blocks, words) in SCRIPTS.items():
    if wanted and key not in wanted:
        continue
    rtl ^= reverse
    texts, path = cases(key, count), system / f"{name}.ttf"
    if not full:
        options = subset.Options(notdef_outline=True, layout_features=["*"], glyph_names=False, hinting=False, name_IDs=[0, 1], drop_tables=["vhea", "vmtx", "VORG", "DSIG", "post", "cvt ", "fpgm", "prep", "gasp", "OS/2", "STAT"] + (["GPOS"] if key.endswith("-bare") else []))
        font = TTFont(path, recalcTimestamp=False)
        # Random cases only from the letters the words need keep the fonts small.
        cutter = subset.Subsetter(options)
        cutter.populate(text="".join(texts) + " \u25cc")
        cutter.subset(font)
        if key.endswith("-bare"):
            add_kerning(font, texts)
        path = fixtures / "fonts" / f"{name}{'-bare' if key.endswith('-bare') else ''}.ttf"
        path.parent.mkdir(exist_ok=True)
        font.save(path)
    elif key.endswith("-bare"):
        font = TTFont(path)
        del font["GPOS"]
        add_kerning(font, texts)
        path = target.parent / f"{name}-bare.ttf"
        font.save(path)
    font = hb.Font(hb.Face(hb.Blob.from_file_path(str(path))))
    script = {"naskh": "arab", "urdu": "arab", "deva-serif": "deva"}.get(key, key).removesuffix("-bare").title()
    script = {"Nko": "Nkoo", "Lao": "Laoo"}.get(script, script)
    result.append({"font": str(path) if full else str(path.relative_to(root)), "script": script, "rtl": rtl,
                   "cases": [[text, shape(font, script, rtl, text)] for text in texts]})
target.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
print(hb.version_string(), sum(len(r["cases"]) for r in result), "cases", target.stat().st_size, "bytes")
