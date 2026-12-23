"""Generates app/typeface's Unicode tables from a directory of UCD 17.0 files:
python3 scripts/typeface-unicode.py UCD_DIR app/typeface"""
import sys
from pathlib import Path

ucd, out = Path(sys.argv[1]), Path(sys.argv[2])
LIMIT = 0x110000


def rows(name):
    for line in (ucd / name).read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip()
        if line and not line.startswith("@"):
            yield [field.strip() for field in line.split(";")]


def ranged(name, wanted=None, column=1):
    for fields in rows(name):
        low, _, high = fields[0].partition("..")
        if wanted is None or fields[1] == wanted:
            for code in range(int(low, 16), int(high or low, 16) + 1):
                yield code, fields[column] if len(fields) > column else fields[1]


GC = ["Other", "Letter", "Mn", "Mc", "Me", "Nd", "Zs", "Cf", "Cc", "Punctuation", "Symbol"]
BIDI = ["L", "R", "AL", "EN", "ES", "ET", "AN", "CS", "NSM", "BN", "B", "S", "WS", "ON", "LRE", "LRO", "RLE", "RLO", "PDF", "LRI", "RLI", "FSI", "PDI"]
JOIN = ["U", "R", "D", "C", "L", "T"]
WORD = ["Other", "CR", "LF", "Newline", "Extend", "ZWJ", "Format", "Regional_Indicator", "Katakana", "Hebrew_Letter", "ALetter", "Single_Quote", "Double_Quote", "MidNumLet", "MidLetter", "MidNum", "Numeric", "ExtendNumLet", "WSegSpace"]
ISC = ["Other", "Avagraha", "Bindu", "Brahmi_Joining_Number", "Cantillation_Mark", "Consonant", "Consonant_Dead", "Consonant_Final", "Consonant_Head_Letter", "Consonant_Initial_Postfixed", "Consonant_Killer", "Consonant_Medial", "Consonant_Placeholder", "Consonant_Preceding_Repha", "Consonant_Prefixed", "Consonant_Subjoined", "Consonant_Succeeding_Repha", "Consonant_With_Stacker", "Gemination_Mark", "Invisible_Stacker", "Joiner", "Modifying_Letter", "Non_Joiner", "Nukta", "Number", "Number_Joiner", "Pure_Killer", "Register_Shifter", "Reordering_Killer", "Syllable_Modifier", "Tone_Letter", "Tone_Mark", "Virama", "Visarga", "Vowel", "Vowel_Dependent", "Vowel_Independent"]
IPC = ["NA", "Right", "Left", "Visual_Order_Left", "Left_And_Right", "Top", "Bottom", "Top_And_Bottom", "Top_And_Right", "Top_And_Left", "Top_And_Left_And_Right", "Bottom_And_Right", "Bottom_And_Left", "Top_And_Bottom_And_Right", "Top_And_Bottom_And_Left", "Overstruck"]

gc, ccc, decompositions = ["Other"] * LIMIT, [0] * LIMIT, {}
start = None
for fields in rows("UnicodeData.txt"):
    code = int(fields[0], 16)
    if fields[1].endswith("First>"):
        start = code
        continue
    for each in range(start if fields[1].endswith("Last>") else code, code + 1):
        gc[each], ccc[each] = {"L": "Letter", "P": "Punctuation", "S": "Symbol"}.get(fields[2][0]) or fields[2] if fields[2][0] in "LPS" or fields[2] in GC else "Other", int(fields[3])
    if fields[5] and not fields[5].startswith("<"):
        decompositions[code] = [int(part, 16) for part in fields[5].split()]

bidi = ["L"] * LIMIT
for low, high, kind in [(0x590, 0x5FF, "R"), (0x7C0, 0x85F, "R"), (0xFB1D, 0xFB4F, "R"), (0x10800, 0x10CFF, "R"), (0x10D40, 0x10EBF, "R"), (0x10F00, 0x10F2F, "R"), (0x10F70, 0x10FFF, "R"), (0x1E800, 0x1EC6F, "R"), (0x1ECC0, 0x1ECFF, "R"), (0x1ED50, 0x1EDFF, "R"), (0x1EF00, 0x1EFFF, "R"),
                        (0x600, 0x7BF, "AL"), (0x860, 0x8FF, "AL"), (0xFB50, 0xFDCF, "AL"), (0xFDF0, 0xFDFF, "AL"), (0xFE70, 0xFEFF, "AL"), (0x10D00, 0x10D3F, "AL"), (0x10EC0, 0x10EFF, "AL"), (0x10F30, 0x10F6F, "AL"), (0x1EC70, 0x1ECBF, "AL"), (0x1ED00, 0x1ED4F, "AL"), (0x1EE00, 0x1EEFF, "AL"), (0x20A0, 0x20CF, "ET")]:
    bidi[low:high + 1] = [kind] * (high + 1 - low)
for code, kind in ranged("DerivedBidiClass.txt"):
    bidi[code] = kind

join, word, isc, ipc = ["U"] * LIMIT, ["Other"] * LIMIT, ["Other"] * LIMIT, ["NA"] * LIMIT
for table, name in [(join, "DerivedJoiningType.txt"), (word, "WordBreakProperty.txt"), (isc, "IndicSyllabicCategory.txt"), (ipc, "IndicPositionalCategory.txt")]:
    for code, value in ranged(name):
        table[code] = value

script = ["Zzzz"] * LIMIT
ISO = {}
SPECIAL = {"Common": "Zyyy", "Inherited": "Zinh"}
names = """Adlam Adlm;Ahom Ahom;Anatolian_Hieroglyphs Hluw;Arabic Arab;Armenian Armn;Avestan Avst;Balinese Bali;Bamum Bamu;Bassa_Vah Bass;Batak Batk;Bengali Beng;Bhaiksuki Bhks;Bopomofo Bopo;Brahmi Brah;Braille Brai;Buginese Bugi;Buhid Buhd;Canadian_Aboriginal Cans;Carian Cari;Caucasian_Albanian Aghb;Chakma Cakm;Cham Cham;Cherokee Cher;Chorasmian Chrs;Coptic Copt;Cuneiform Xsux;Cypriot Cprt;Cypro_Minoan Cpmn;Cyrillic Cyrl;Deseret Dsrt;Devanagari Deva;Dives_Akuru Diak;Dogra Dogr;Duployan Dupl;Egyptian_Hieroglyphs Egyp;Elbasan Elba;Elymaic Elym;Ethiopic Ethi;Garay Gara;Georgian Geor;Glagolitic Glag;Gothic Goth;Grantha Gran;Greek Grek;Gujarati Gujr;Gunjala_Gondi Gong;Gurmukhi Guru;Gurung_Khema Gukh;Han Hani;Hangul Hang;Hanifi_Rohingya Rohg;Hanunoo Hano;Hatran Hatr;Hebrew Hebr;Hiragana Hira;Imperial_Aramaic Armi;Inscriptional_Pahlavi Phli;Inscriptional_Parthian Prti;Javanese Java;Kaithi Kthi;Kannada Knda;Katakana Kana;Kawi Kawi;Kayah_Li Kali;Kharoshthi Khar;Khitan_Small_Script Kits;Khmer Khmr;Khojki Khoj;Khudawadi Sind;Kirat_Rai Krai;Lao Laoo;Latin Latn;Lepcha Lepc;Limbu Limb;Linear_A Lina;Linear_B Linb;Lisu Lisu;Lycian Lyci;Lydian Lydi;Mahajani Mahj;Makasar Maka;Malayalam Mlym;Mandaic Mand;Manichaean Mani;Marchen Marc;Masaram_Gondi Gonm;Medefaidrin Medf;Meetei_Mayek Mtei;Mende_Kikakui Mend;Meroitic_Cursive Merc;Meroitic_Hieroglyphs Mero;Miao Plrd;Modi Modi;Mongolian Mong;Mro Mroo;Multani Mult;Myanmar Mymr;Nabataean Nbat;Nag_Mundari Nagm;Nandinagari Nand;New_Tai_Lue Talu;Newa Newa;Nko Nkoo;Nushu Nshu;Nyiakeng_Puachue_Hmong Hmnp;Ogham Ogam;Ol_Chiki Olck;Ol_Onal Onao;Old_Hungarian Hung;Old_Italic Ital;Old_North_Arabian Narb;Old_Permic Perm;Old_Persian Xpeo;Old_Sogdian Sogo;Old_South_Arabian Sarb;Old_Turkic Orkh;Old_Uyghur Ougr;Oriya Orya;Osage Osge;Osmanya Osma;Pahawh_Hmong Hmng;Palmyrene Palm;Pau_Cin_Hau Pauc;Phags_Pa Phag;Phoenician Phnx;Psalter_Pahlavi Phlp;Rejang Rjng;Runic Runr;Samaritan Samr;Saurashtra Saur;Sharada Shrd;Shavian Shaw;Siddham Sidd;SignWriting Sgnw;Sinhala Sinh;Sogdian Sogd;Sora_Sompeng Sora;Soyombo Soyo;Sundanese Sund;Sunuwar Sunu;Syloti_Nagri Sylo;Syriac Syrc;Tagalog Tglg;Tagbanwa Tagb;Tai_Le Tale;Tai_Tham Lana;Tai_Viet Tavt;Takri Takr;Tamil Taml;Tangsa Tnsa;Tangut Tang;Telugu Telu;Thaana Thaa;Thai Thai;Tibetan Tibt;Tifinagh Tfng;Tirhuta Tirh;Todhri Todr;Toto Toto;Tulu_Tigalari Tutg;Ugaritic Ugar;Vai Vaii;Vithkuqi Vith;Wancho Wcho;Warang_Citi Wara;Yezidi Yezi;Yi Yiii;Zanabazar_Square Zanb;Sidetic Sidt;Tai_Yo Tayo;Tolong_Siki Tols;Beria_Erfe Berf"""
for pair in names.split(";"):
    name, iso = pair.split()
    ISO[name] = iso
ISO.update(SPECIAL)
for code, value in ranged("Scripts.txt"):
    script[code] = ISO[value]
scripts = ["Zyyy", "Zinh", "Zzzz"] + sorted(set(script) - {"Zyyy", "Zinh", "Zzzz"})

flags = [0] * LIMIT
for bit, (name, prop) in enumerate([("emoji-data.txt", "Emoji"), ("emoji-data.txt", "Emoji_Presentation"), ("emoji-data.txt", "Emoji_Modifier"), ("emoji-data.txt", "Extended_Pictographic"), ("DerivedCoreProperties.txt", "Default_Ignorable_Code_Point")]):
    for code, _ in ranged(name, prop):
        flags[code] |= 1 << bit

# One record per distinct combination: gc 4, bidi 5, join 3, ccc 8, word 5, flags 5, script 8, isc 6, ipc 4.
records, starts, kinds = {}, [], []
previous = None
for code in range(LIMIT):
    value, shift = 0, 0
    for part, bits in [(GC.index(gc[code]), 4), (BIDI.index(bidi[code]), 5), (JOIN.index(join[code]), 3), (ccc[code], 8), (WORD.index(word[code]), 5), (flags[code], 5), (scripts.index(script[code]), 8), (ISC.index(isc[code]), 6), (IPC.index(ipc[code]), 4)]:
        assert part < 1 << bits
        value |= part << shift
        shift += bits
    if value != previous:
        starts.append(code)
        kinds.append(records.setdefault(value, len(records)))
        previous = value


def table(name, kind, values, doc=None):
    text = [f"/// {doc}"] if doc else []
    text.append(f"priv const {name}: [{kind}; {len(values)}] = [")
    line = "   "
    for value in values:
        piece = f" {value},"
        if len(line) + len(piece) > 200:
            text.append(line)
            line = "   "
        line += piece
    return text + [line, "]", ""]


def names_of(prefix, items):
    return [f"priv const {prefix}_{item.upper()}: u32 = {index}" for index, item in enumerate(items)] + [""]


TAGS = {"Hira": "kana", "Kana": "kana", "Laoo": "lao ", "Yiii": "yi  ", "Nkoo": "nko ", "Vaii": "vai ", "Zyyy": "DFLT", "Zinh": "DFLT", "Zzzz": "DFLT"}
tag = lambda text: int.from_bytes(text.encode(), "big")
head = "/// Generated by scripts/typeface-unicode.py from Unicode 17.0; do not edit by hand."
lines = [head, "namespace typeface", ""]
lines += table("PROP_STARTS", "u32", starts, "Range `i` runs from `PROP_STARTS[i]` to the next start and has the packed properties `PROP_RECORDS[PROP_KINDS[i]]`.")
lines += table("PROP_KINDS", "u16", kinds)
lines += table("PROP_RECORDS", "u64", list(records))
lines += table("SCRIPT_TAGS", "u32", [tag(TAGS.get(name, name.lower())) for name in scripts], "OpenType tag of each script id.")
(out / "unicode_table.blood").write_text("\n".join(lines))

used_scripts = ["Zyyy", "Zinh", "Zzzz", "Arab", "Beng", "Cyrl", "Deva", "Grek", "Gujr", "Guru", "Hang", "Hani", "Hebr", "Hira", "Kana", "Khmr", "Knda", "Laoo", "Latn", "Mlym", "Mong", "Mymr", "Nkoo", "Orya", "Phag", "Sinh", "Syrc", "Taml", "Telu", "Thaa", "Thai", "Tibt", "Bopo", "Armn", "Geor", "Ethi"]
lines = [head, "namespace typeface", ""]
lines += names_of("GC", GC) + names_of("BIDI", BIDI) + names_of("JOIN", JOIN) + names_of("WB", WORD) + names_of("ISC", ISC) + names_of("IPC", IPC)
lines += [f"priv const SCRIPT_{name.upper()}: u32 = {scripts.index(name)}" for name in used_scripts] + [""]
(out / "unicode_names.blood").write_text("\n".join(lines))

excluded = {code for code, _ in ranged("DerivedNormalizationProps.txt", "Full_Composition_Exclusion")}
keys = sorted(decompositions)
pairs = [(first, second, code) for code in keys if code not in excluded for first, second in [decompositions[code]]]
pairs.sort()
mirrors = sorted((int(a, 16), int(b, 16)) for a, b in rows("BidiMirroring.txt"))
brackets = sorted((int(a, 16), int(b, 16), kind) for a, b, kind in rows("BidiBrackets.txt"))
lines = [head, "namespace typeface", ""]
lines += table("DECOMPOSED", "u32", keys, "Characters with a canonical decomposition, then its first and second character (0 for a singleton).")
lines += table("DECOMPOSED_FIRST", "u32", [decompositions[key][0] for key in keys])
lines += table("DECOMPOSED_SECOND", "u32", [(decompositions[key] + [0])[1] for key in keys])
lines += table("COMPOSED_PAIRS", "u64", [first << 32 | second for first, second, _ in pairs], "Pairs that compose, first character in the high half, and what they compose to.")
lines += table("COMPOSED", "u32", [code for _, _, code in pairs])
lines += table("MIRROR_FROM", "u32", [a for a, _ in mirrors], "Characters drawn mirrored in right-to-left text.")
lines += table("MIRROR_TO", "u32", [b for _, b in mirrors])
lines += table("BRACKETS", "u32", [a for a, _, _ in brackets], "Paired brackets: the bracket, its partner, and whether it opens.")
lines += table("BRACKET_PARTNER", "u32", [b for _, b, _ in brackets])
lines += table("BRACKET_OPENS", "bool", ["true" if kind == "o" else "false" for _, _, kind in brackets])
(out / "normal_table.blood").write_text("\n".join(lines))
print(len(starts), "ranges,", len(records), "records,", len(scripts), "scripts,", len(pairs), "compositions")
