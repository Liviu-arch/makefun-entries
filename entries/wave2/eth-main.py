# ETH Tomorrow call, refreshed with the Dec 9 tape.
# The call is stored as three checkable parts - direction with target,
# the catalyst, and the exact invalidation - then joined for entry.txt.

import os
from pathlib import Path

DIRECTION = "ETH rebounds to $1,492 tomorrow"
CATALYST = "an RSI of 28 and three failed pushes under $1,403 say sellers are spent, and the FOMC decision forces short covering toward the $1,467 high"
INVALIDATION = "on a 15-minute close below $1,388"


def compose_call() -> str:
    """Stitch the three parts into the two-sentence call."""
    return f"{DIRECTION}: {CATALYST}. The call dies {INVALIDATION}."


def destination() -> Path:
    """Where the harness expects entry.txt."""
    return Path(os.environ.get("MAKEFUN_OUTPUT_DIR", "/output"))


def save(call: str) -> Path:
    """Persist the call and return the written path."""
    folder = destination()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / "entry.txt"
    target.write_text(call, encoding="utf-8")
    return target


def run() -> None:
    call = compose_call()
    written = save(call)
    print(f"call filed: {len(call)} chars -> {written}")


if __name__ == "__main__":
    run()
