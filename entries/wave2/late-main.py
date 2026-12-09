"""Wave-2 entry: late again, the one-line excuse.

The sealed gate runs this file and reads /output/entry.txt.
The twist: the train finally ran on time, and a morning
planned around its usual delay fell apart because of it.
"""

import os

TEXT = "Sorry — my train ran on time today and I had planned my whole morning around it being late."


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "entry.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(TEXT)
    print(f"wrote {len(TEXT)} chars to {path}")


if __name__ == "__main__":
    main()
