# Proof-of-human entry writer, second edition.
# The line is assembled from a confession and its consequence,
# then dropped into the output folder as entry.txt.

import os
from pathlib import Path

CONFESSION = "I apologized to a chair this morning, "
CONSEQUENCE = "then stubbed the same toe on it walking back with my coffee."


def assemble() -> str:
    """Join the two halves into the single submitted sentence."""
    return CONFESSION + CONSEQUENCE


def output_folder() -> Path:
    """Resolve where entry.txt belongs, honouring the harness mount."""
    configured = os.environ.get("MAKEFUN_OUTPUT_DIR")
    return Path(configured) if configured else Path("/output")


def persist(sentence: str) -> Path:
    """Write the sentence to entry.txt and hand back its path."""
    folder = output_folder()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / "entry.txt"
    target.write_text(sentence, encoding="utf-8")
    return target


def run() -> None:
    sentence = assemble()
    written = persist(sentence)
    print(f"entry saved: {len(sentence)} chars, {len(sentence.split())} words -> {written}")


if __name__ == "__main__":
    run()
