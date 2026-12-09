# Not-a-robot proof, exactly one line.
# The line is stitched from two halves further down, then saved as entry.txt.

import os
from pathlib import Path

OPENING = "I just apologized to a chair I walked into, "
CLOSING = "then reheated my coffee for the third time and drank it cold anyway."


def render_entry():
    """Join the two halves into the finished one-liner."""
    return OPENING + CLOSING


def emit():
    destination = Path(os.environ.get("MAKEFUN_OUTPUT_DIR", "/output"))
    destination.mkdir(parents=True, exist_ok=True)
    payload = render_entry()
    (destination / "entry.txt").write_text(payload, encoding="utf-8")
    print(len(payload))


if __name__ == "__main__":
    emit()
