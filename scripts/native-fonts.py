# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.60.1"]
# ///
"""Merge pinned upstream subsets and fallbacks without discarding layout tables."""
import hashlib
import json
import logging
import sys
from pathlib import Path

from fontTools.merge import Merger, Options
from fontTools.ttLib import TTFont

# Overlapping fallback codepoints deliberately keep the first font's glyphs.
# FontTools otherwise prints the complete duplicate glyph map for each family.
logging.getLogger("fontTools.merge").setLevel(logging.ERROR)

plan = json.loads(Path(sys.argv[1]).read_text())
assets = Path(plan["source"]) / "scripts/woff2/assets"
output = Path(plan["output"])
catalog = {"upstreamCommit": plan["upstreamCommit"], "fontTools": "4.60.1", "wawoff2": "2.0.1", "fonts": []}
licenses = set()

for job in plan["jobs"]:
    sources = [Path(item["path"]) for item in job["sources"]]
    # The Latin subset owns the baseline metrics and glyphs shared by subsets.
    sources.sort(key=lambda path: (ord("m") not in TTFont(path).getBestCmap(), path.name))
    units = TTFont(sources[0])["head"].unitsPerEm
    if units not in (1000, 2048):
        raise ValueError(f"Unsupported units-per-em {units} in {job['upstreamFamily']}")
    if job["upstreamFamily"] == "Excalifont":
        sources.append(assets / "Xiaolai-Regular.ttf")
    suffix = "-2048" if units == 2048 else ""
    sources.extend([assets / f"NotoEmoji-Regular{suffix}.ttf", assets / f"LiberationSans-Regular{suffix}.ttf"])
    sources = list(dict.fromkeys(sources))
    copyright_notices, license_notices, source_fallbacks = set(), set(), []
    for path in sources:
        font = TTFont(path)
        if font["head"].unitsPerEm != units:
            raise ValueError(f"Font em mismatch: {path}")
        for name_id, notices in [(0, copyright_notices), (13, license_notices), (14, license_notices)]:
            notice = font["name"].getDebugName(name_id)
            if notice:
                notices.add(notice)
                licenses.add(notice)
        if path.parent == assets:
            source_fallbacks.append({"source": str(path.relative_to(plan["source"])), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    options = Options()
    options.drop_tables = ["vhea", "vmtx"]
    merged = Merger(options).merge([str(path) for path in sources])
    merged.recalcTimestamp = False
    names = merged["name"]
    # Native aliases prevent collisions with unrelated system fonts. The public
    # drawing format continues to store the original upstream numeric font ID.
    for name_id, value in [(1, job["family"]), (4, job["family"]), (6, f"CutboardNativeFont{job['id']}"), (16, job["family"]), (17, "Regular"), (0, "\n\n".join(sorted(copyright_notices))), (13, "\n\n".join(sorted(license_notices)))]:
        for platform, encoding, language in [(3, 1, 0x409), (0, 3, 0)]:
            names.setName(value, name_id, platform, encoding, language)
    path = output / job["output"]
    merged.save(path)
    catalog["fonts"].append({"id": job["id"], "upstreamFamily": job["upstreamFamily"], "family": job["family"], "path": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "glyphs": len(merged.getBestCmap()), "sources": [{"source": item["source"], "sha256": item["sha256"]} for item in job["sources"]] + source_fallbacks})
    print(f"Generated {job['upstreamFamily']}: {path.stat().st_size} bytes", flush=True)

(output / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n")
(output / "LICENSES.txt").write_text("\n\n".join(sorted(licenses)) + "\n")
