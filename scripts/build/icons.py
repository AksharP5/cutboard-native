#!/usr/bin/env python3
"""Writes packaging/icon.png, icon.ico and icon.icns from packaging/icon.svg. Needs rsvg-convert. Run it when the SVG changes."""
import struct
import subprocess
from pathlib import Path

PACKAGING = Path(__file__).resolve().parents[2] / "packaging"
SVG = (PACKAGING / "icon.svg").read_text()

# macOS icons leave a margin: the plate is 824 of 1024 pixels wide.
MARGIN = 128 * (1024 / 824 - 1) / 2
MAC_SVG = SVG.replace('viewBox="0 0 128 128"', f'viewBox="{-MARGIN} {-MARGIN} {128 + 2 * MARGIN} {128 + 2 * MARGIN}"')


def png(svg: str, size: int) -> bytes:
    command = ["rsvg-convert", "-w", str(size), "-h", str(size)]
    return subprocess.run(command, input=svg.encode(), capture_output=True, check=True).stdout


def ico() -> bytes:
    images = [(size, png(SVG, size)) for size in (16, 20, 24, 32, 40, 48, 64, 128, 256)]
    head = struct.pack("<HHH", 0, 1, len(images))
    at = len(head) + 16 * len(images)
    table = b""
    for size, data in images:
        table += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), at)
        at += len(data)
    return head + table + b"".join(data for _, data in images)


def icns() -> bytes:
    kinds = {b"ic11": 32, b"ic12": 64, b"ic07": 128, b"ic13": 256, b"ic08": 256, b"ic14": 512, b"ic09": 512, b"ic10": 1024}
    body = b""
    for kind, size in kinds.items():
        data = png(MAC_SVG, size)
        body += kind + struct.pack(">I", len(data) + 8) + data
    return b"icns" + struct.pack(">I", len(body) + 8) + body


(PACKAGING / "icon.png").write_bytes(png(SVG, 256))
(PACKAGING / "icon.ico").write_bytes(ico())
(PACKAGING / "icon.icns").write_bytes(icns())
