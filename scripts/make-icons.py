#!/usr/bin/env python3
"""Draw the toolbar icons (two caption bars on a dark rounded square).
Pure standard library: a tiny PNG writer with 4x supersampling.
Usage: python3 scripts/make-icons.py   (writes extension/icons/{16,32,48,128}.png)
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
BG = (13, 13, 13)
YELLOW = (255, 212, 0)
WHITE = (255, 255, 255)


def inside_round_rect(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def shape_color(u, v):
    """Colour at unit coordinates (0..1), or None for transparent."""
    if not inside_round_rect(u, v, 0, 0, 1, 1, 0.2):
        return None
    if inside_round_rect(u, v, 0.16, 0.50, 0.84, 0.64, 0.07):
        return YELLOW
    if inside_round_rect(u, v, 0.16, 0.72, 0.62, 0.86, 0.07):
        return WHITE
    # Small "hand" mark: three fingers above the captions.
    for x0 in (0.30, 0.44, 0.58):
        if inside_round_rect(u, v, x0, 0.16, x0 + 0.10, 0.40, 0.05):
            return WHITE
    return BG


def render(size, ss=4):
    rows = []
    for y in range(size):
        row = bytearray([0])  # filter type 0
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = shape_color((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size)
                    if c:
                        acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255
            n = ss * ss
            alpha = acc[3] / n
            if alpha:
                row += bytes([round(acc[0] * 255 / acc[3]), round(acc[1] * 255 / acc[3]), round(acc[2] * 255 / acc[3]), round(alpha)])
            else:
                row += b"\0\0\0\0"
        rows.append(bytes(row))
    return png(size, size, b"".join(rows))


def png(w, h, raw):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        (OUT / f"{size}.png").write_bytes(render(size))
        print(f"wrote {OUT / f'{size}.png'}")
