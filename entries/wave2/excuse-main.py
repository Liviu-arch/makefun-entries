"""Wave-2 entry: best excuse wins.

The sealed gate runs this file and reads /output/entry.txt.
The excuse: code that works first try is the scariest code,
so the last two days went to waiting for the break.
"""

import os

TEXT = "My code worked on the first try, so I spent the deadline's last two days waiting for the part where it breaks."


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "entry.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(TEXT)
    print(f"wrote {len(TEXT)} chars to {path}")


if __name__ == "__main__":
    main()
