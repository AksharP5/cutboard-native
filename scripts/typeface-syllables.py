"""Generates app/typeface/syllable_table.blood from HarfBuzz 14.2's sources, whose syllable grammars and character
classes the Indic, Khmer, Myanmar and universal shapers follow:
python3 scripts/typeface-syllables.py HARFBUZZ/src app/typeface"""
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path

src, out = Path(sys.argv[1]).resolve(), Path(sys.argv[2])


def numbers(text, name):
    body = re.search(rf"{name}\[\] = \{{(.*?)\}};", text, re.S).group(1)
    return [int(part.strip().rstrip("u")) for part in body.split(",") if part.strip()]


class Machine:
    """A Ragel scanner as its tables describe it: `scan` runs it as the generated C does, `table` turns it into a plain
    automaton whose states say which syllable, if any, ends there."""

    def __init__(self, name):
        text = (src / f"hb-ot-shaper-{name}-machine.hh").read_text(encoding="utf-8")
        prefix = f"_{name}_syllable_machine_"
        self.keys, self.spans, self.offsets, self.entries, self.targets, self.actions, self.eof = (
            numbers(text, prefix + part) for part in ["trans_keys", "key_spans", "index_offsets", "indicies", "trans_targs", "trans_actions", "eof_trans"])
        self.start = int(re.search(rf"{name}_syllable_machine_start = (\d+)", text).group(1))
        kinds = re.search(rf"enum {name}_syllable_type_t \{{(.*?)\}}", text, re.S).group(1)
        self.types = [kind.strip() for kind in kinds.split(",") if kind.strip()]
        body = re.sub(r"#line.*", "", text[text.index("_eof_trans:"):text.index("_again:")])
        self.kinds = {0: ("go",)}

        def by_act(match):
            found = re.findall(r"case (\d+):\s*\{\{p = \(\(te\)\)-1;\}\s*found_syllable \((\w+)\)", match.group(2))
            self.kinds[int(match.group(1))] = ("back", {int(act): self.types.index(kind) for act, kind in found})
            return ""

        body = re.sub(r"\tcase (\d+):\s*\{\tswitch\( act \) \{(.*?)\n\t\}\n\t\}\n", by_act, body, flags=re.S)
        parts = re.split(r"\tcase (\d+):", body)
        for number, action in zip(map(int, parts[1::2]), parts[2::2]):
            found, act = re.search(r"found_syllable \((\w+)\)", action), re.search(r"act = (\d+);", action)
            if found:
                kind = "here" if "{te = p+1;" in action else "before" if "{te = p;p--;" in action else "back"
                self.kinds[number] = (kind, self.types.index(found.group(1)))
            else:
                self.kinds[number] = ("mark", int(act.group(1)) if act else None)
        assert set(self.kinds) >= set(self.actions), (name, set(self.actions) - set(self.kinds))

    def transition(self, state, category):
        low, high, span, offset = self.keys[2 * state], self.keys[2 * state + 1], self.spans[state], self.offsets[state]
        return self.entries[offset + (category - low if span > 0 and low <= category <= high else span)]

    def follow(self, transition):
        return self.targets[transition], self.kinds[self.actions[transition]]

    def scan(self, categories):
        out, p, ts, te, act, state = [], 0, 0, 0, None, self.start
        while ts < len(categories):
            at_end = p == len(categories)
            state, kind = self.follow(self.eof[state] - 1 if at_end else self.transition(state, categories[p]))
            if kind[0] == "mark":
                te, act = p + 1, kind[1] if kind[1] is not None else act
            elif kind[0] != "go":
                te = {"here": p + 1, "before": p, "back": te}[kind[0]]
                out.append((te - ts, kind[1][act] if isinstance(kind[1], dict) else kind[1]))
                ts, p = te, te - 1
                state = self.start
            p += 1
        return out

    def table(self, categories):
        """Rows of next states (0 stops) and the type accepted in each state (15 for none). State 1 is the start."""
        nodes, order = {}, []

        def node(key):
            if key not in nodes:
                nodes[key] = len(nodes) + 1
                order.append(key)
            return nodes[key]

        node((self.start, None, False))
        rows, accepts = [], []
        for key in order:
            if key[0] == "end":
                rows.append([0] * categories)
                accepts.append(key[1])
                continue
            state, act, marked = key
            row = []
            for category in range(categories):
                target, kind = self.follow(self.transition(state, category))
                if kind[0] == "go":
                    row.append(node((target, act, False)))
                elif kind[0] == "mark":
                    row.append(node((target, kind[1] if kind[1] is not None else act, True)))
                elif kind[0] == "here":
                    row.append(node(("end", kind[1])))
                else:
                    row.append(0)
            rows.append(row)
            accepted = 15
            kind = self.follow(self.eof[state] - 1)[1] if self.eof[state] else ("go",)
            if kind[0] == "before" or marked:
                accepted = kind[1][act] if isinstance(kind[1], dict) else kind[1]
            accepts.append(accepted)
        rows, accepts = [[0] * categories] + rows, [15] + accepts
        # Merge states that behave alike.
        group = accepts[:]
        while True:
            keys = [(group[i], tuple(group[n] for n in rows[i])) for i in range(len(rows))]
            names = {}
            fresh = [names.setdefault(key, len(names)) for key in keys]
            if len(set(fresh)) == len(set(group)):
                break
            group = fresh
        first = {}
        for i, name in enumerate(fresh):
            first.setdefault(name, i)
        small = [[fresh[n] for n in rows[first[name]]] for name in range(len(first))]
        assert fresh[0] == 0 and fresh[1] == 1
        return small, [accepts[first[name]] for name in range(len(first))]


def scan_table(rows, accepts, categories):
    out, start = [], 0
    while start < len(categories):
        state, end, kind = 1, start + 1, None
        for i in range(start, len(categories)):
            state = rows[state][categories[i]]
            if state == 0:
                break
            if accepts[state] != 15:
                end, kind = i + 1, accepts[state]
        out.append((end - start, kind))
        start = end
    return out


probe = r"""
#include "hb.hh"
#include "hb-ot-shaper-indic-table.cc"
#include "hb-ot-shaper-use-table.hh"
#include <cstdio>
int main() {
  for (unsigned u = 0; u < 0x110000; u++) printf("%u %u\n", hb_indic_get_categories(u), hb_use_get_category(u));
}
"""
with tempfile.TemporaryDirectory() as scratch:
    (Path(scratch) / "probe.cc").write_text(probe)
    subprocess.run(["c++", "-w", "-std=c++17", "-DHB_NO_MT", f"-I{src}", "-o", f"{scratch}/probe", f"{scratch}/probe.cc", "-Wl,--unresolved-symbols=ignore-all"], check=True)
    values = [tuple(map(int, line.split())) for line in subprocess.run([f"{scratch}/probe"], check=True, capture_output=True, text=True).stdout.splitlines()]

text = ["/// Generated by scripts/typeface-syllables.py from HarfBuzz 14.2; do not edit by hand.", "namespace typeface", ""]


def emit(name, type_, values, doc=None):
    if doc:
        text.append(f"/// {doc}")
    text.append(f"priv const {name}: [{type_}; {len(values)}] = [")
    line = "   "
    for value in values:
        piece = f" {value},"
        if len(line) + len(piece) > 200:
            text.append(line)
            line = "   "
        line += piece
    text.extend([line, "]", ""])


for index, name, doc in [(0, "INDIC", "Range `i` runs from `INDIC_STARTS[i]` to the next start; its value is a syllable category, plus 256 times a position."), (1, "USE", "The same for the universal shaper's categories.")]:
    starts = [u for u in range(0x110000) if u == 0 or values[u][index] != values[u - 1][index]]
    emit(f"{name}_STARTS", "u32", starts, doc)
    emit(f"{name}_VALUES", "u16", [values[u][index] for u in starts])

random.seed(1)
for name in ["indic", "khmer", "myanmar", "use"]:
    machine = Machine(name)
    count = 58
    rows, accepts = machine.table(count)
    for _ in range(40000):
        case = [random.randrange(count) for _ in range(random.randint(1, 4))] if random.random() < 0.2 else []
        state = machine.start
        for _ in range(random.randint(1, 14)):
            # Walk along live transitions so that long syllables come up.
            live = [c for c in range(count) if rows[1][c]]
            case.append(random.choice(live))
        assert machine.scan(case) == scan_table(rows, accepts, case), (name, case, machine.scan(case), scan_table(rows, accepts, case))
    # One random walk through the automaton itself per step reaches the deep states.
    for _ in range(40000):
        case, state = [], 1
        while len(case) < 20:
            choices = [c for c in range(count) if rows[state][c]]
            if not choices:
                break
            case.append(random.choice(choices))
            state = rows[state][case[-1]]
        assert machine.scan(case) == scan_table(rows, accepts, case), (name, case, machine.scan(case), scan_table(rows, accepts, case))
    # Categories the grammar treats alike share a column.
    columns, column_of = {}, []
    for category in range(count):
        column_of.append(columns.setdefault(tuple(row[category] for row in rows), len(columns)))
    width = len(columns)
    upper = name.upper()
    kinds = ", ".join(f"{i} {kind.removeprefix(name + '_').replace('_', ' ')}" for i, kind in enumerate(machine.types))
    text.append(f"priv const {upper}_WIDTH: u64 = {width}")
    emit(f"{upper}_COLUMNS", "u8", column_of, f"{name.capitalize()} syllables: {kinds}; 15 is none.")
    emit(f"{upper}_ACCEPTS", "u8", accepts)
    flat = [row[list(column_of).index(c)] for row in rows for c in range(width)]
    assert max(flat) < 256
    emit(f"{upper}_STATES", "u8", flat)
    print(name, len(rows), "states", width, "columns")

vowels = (src / "hb-ot-shaper-vowel-constraints.cc").read_text(encoding="utf-8")
pairs, first = [], []
body = vowels[vowels.index("case HB_SCRIPT_DEVANAGARI"):]
for line in body.splitlines():
    if (found := re.findall(r"0x([0-9A-F]+)u == buffer->cur \((\d)\)\.codepoint", line)):
        code, at = found[0]
        if (own := re.search(r"0x([0-9A-F]+)u == buffer->cur \(\)", line)):
            first = [int(own.group(1), 16)]
        if at == "2" or "if (0x094Du" in line:
            continue
        pairs += [(lead, int(code, 16)) for lead in first]
    elif (own := re.search(r"0x([0-9A-F]+)u == buffer->cur \(\)", line)):
        first = [int(own.group(1), 16)]
    elif (found := re.match(r"(\t+ *)((?:case 0x[0-9A-F]+u: ?)+)$", line)):
        codes = [int(code, 16) for code in re.findall(r"0x([0-9A-F]+)", found.group(2))]
        if found.group(1) == "\t  ":
            first = codes
        else:
            pairs += [(lead, code) for lead in first for code in codes]
emit("VOWEL_PAIRS", "u64", sorted((a << 32) | b for a, b in pairs), "Letters followed by vowel signs that together look like another vowel: `first << 32 | second`.")
print(len(pairs), "vowel pairs")
(out / "syllable_table.blood").write_text("\n".join(text).rstrip() + "\n", encoding="utf-8")
