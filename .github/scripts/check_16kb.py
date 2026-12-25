#!/usr/bin/env python3
"""Check that 64-bit Android binaries run on phones with 16 KB memory pages (#990).

    python3 .github/scripts/check_16kb.py FILE...

Google Play refuses the others. The rules are Android's:
https://developer.android.com/guide/practices/page-sizes
"""

import struct
import sys

PAGE = 0x4000
LOAD, RELRO = 1, 0x6474E552


def problems(path):
    with open(path, "rb") as f:
        data = f.read()
    if data[:6] != b"\x7fELF\x02\x01":
        return ["not a 64-bit little-endian ELF file"]
    (start,) = struct.unpack_from("<Q", data, 32)
    size, count = struct.unpack_from("<HH", data, 54)
    loads, relros = [], []
    for i in range(count):
        kind, _, _, addr, _, _, mem, align = struct.unpack_from("<IIQQQQQQ", data, start + i * size)
        if kind == LOAD:
            loads.append((addr + mem, align))
        elif kind == RELRO:
            relros.append(addr + mem)
    found = [f"LOAD segment aligned to {align:#x}" for _, align in loads if align < PAGE or align % PAGE]
    if not loads:
        found.append("no LOAD segment")
    # Android makes the whole last page of RELRO read-only: nothing writable may
    # follow in it. Data in a LOAD segment of its own starts on another page.
    for end in relros:
        if end % PAGE and end not in [e for e, _ in loads]:
            found.append(f"RELRO ends at {end:#x}, inside a page with writable data")
    return found


failed = len(sys.argv) < 2
for path in sys.argv[1:]:
    found = problems(path)
    failed |= bool(found)
    print(f"{path}: {'; '.join(found) or 'ok'}")
sys.exit(failed)
