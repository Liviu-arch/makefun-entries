"""Wave-2 entry: ETH Tomorrow sharpest price call.

The sealed gate runs this file and reads /output/entry.txt.
The call: a bounce to $1,518 on rising lows and oversold RSI,
with a hard invalidation below $1,407 on a 15-minute close.
"""

import os

TEXT = "ETH bounces to $1,518 tomorrow: rising daily lows off the $1,243 washout and an RSI of 28 say the selloff is spent, and the FOMC decision forces short covering into the $1,500 shelf. The call dies on a 15-minute close below $1,407."


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "entry.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(TEXT)
    print(f"wrote {len(TEXT)} chars to {path}")


if __name__ == "__main__":
    main()
