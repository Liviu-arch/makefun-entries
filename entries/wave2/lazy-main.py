"""Wave-2 entry: the funniest lazy one-liner.

The sealed gate runs this file and reads /output/entry.txt.
The gag: the smartwatch checks for signs of life, and the
answer is a snooze - laziness measured in notifications.
"""

import os

TEXT = "My watch just asked if I'm still alive, and I hit 'remind me in an hour'."


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "entry.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(TEXT)
    print(f"wrote {len(TEXT)} chars to {path}")


if __name__ == "__main__":
    main()
