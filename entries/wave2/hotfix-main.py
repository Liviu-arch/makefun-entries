"""Wave-2 entry: Friday 5 PM hotfix, sharpest one-liner.

The sealed gate runs this file and reads /output/entry.txt.
The line reads like a real commit subject: what broke, what
the fix was, and the weekend saved - all in one breath.
"""

import os

TEXT = "hotfix: revert 16:58 deploy that 500'd checkout; weekend restored"


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "entry.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(TEXT)
    print(f"wrote {len(TEXT)} chars to {path}")


if __name__ == "__main__":
    main()
