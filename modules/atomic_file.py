# © 2026 Herman Kwan | Released under the MIT License
# modules/atomic_file.py
# Atomic file replacement with Windows sharing-violation retry and fallback.
# @layer backend
# @version v1.1.1.20261228.1 | @date 2026-12-28 | Ported from VideoSequencer: retry WinError 5/32/33 on os.replace

from __future__ import annotations

import errno
import os
import time
import uuid
from pathlib import Path

# Windows: 5 access denied, 32 sharing violation, 33 lock violation.
_RETRY_WINERRORS = {5, 32, 33}
_DELAYS = (0.02, 0.05, 0.1, 0.2, 0.4, 0.8)


def _retryable(exc: OSError) -> bool:
    return (
        getattr(exc, "winerror", None) in _RETRY_WINERRORS
        or exc.errno in (errno.EACCES, errno.EBUSY)
    )


def replace_with_retry(src: str | Path, dst: str | Path) -> None:
    """os.replace, retrying while another process briefly holds the target.

    On Windows a target opened by antivirus, the search indexer, or a
    reader without delete-sharing makes os.replace fail with WinError 5
    even though the lock clears milliseconds later.
    """
    for delay in _DELAYS:
        try:
            os.replace(src, dst)
            return
        except OSError as exc:
            if not _retryable(exc):
                raise
            time.sleep(delay)
    os.replace(src, dst)


def _write_in_place(path: Path, data: bytes) -> None:
    mode = "r+b" if path.exists() else "w+b"
    with open(path, mode) as handle:
        handle.seek(0)
        handle.write(data)
        handle.truncate()
        handle.flush()
        os.fsync(handle.fileno())


def write_text_atomic(
    path: Path, text: str, *, fallback_in_place: bool = False
) -> bool:
    """Write via a unique tmp file plus retried replace.

    With fallback_in_place, a target that stays locked against replace is
    rewritten in place (for rebuildable metadata such as owner.json), and
    total failure returns False instead of raising. Without it, failure
    raises so callers never believe critical state was saved.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{uuid.uuid4().hex[:12]}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        try:
            replace_with_retry(tmp, path)
            return True
        except OSError:
            if not fallback_in_place:
                raise
        try:
            _write_in_place(path, text.encode("utf-8"))
            return True
        except OSError:
            return False
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
