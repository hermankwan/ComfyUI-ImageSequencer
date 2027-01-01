# © 2027 Herman Kwan | Released under the MIT License
# modules/prompt_sequence.py
# Strict prompt JSON parsing: prompts.json plus single-prompt files merged into one sequence.
# @layer backend
# @version v1.1.0.20261227.1 | @date 2026-12-27 | Duplicate join is a silent no-op; release comment polish

from __future__ import annotations

import csv
import io
import json
import os
import re
import unicodedata
import uuid
from typing import Any

from ..utils.helpers import natural_sort_key

PROMPTS_FILENAME = "prompts.json"
PROMPT_KIND = "prompt_sequence"
_ENTRY_KEYS = {"name", "prompt"}
_NAME_RE = re.compile(r"^[^\x00-\x1f/\\:*?\"<>|]+$")


class PromptFormatError(ValueError):
    """A prompt JSON file does not match the strict ImageSequencer format."""


def _fail(where: str, message: str) -> None:
    raise PromptFormatError(f"{where}: {message}")


def validate_entry(raw: Any, where: str, default_name: str = "") -> dict[str, str]:
    if not isinstance(raw, dict):
        _fail(where, "entry must be an object with name and prompt fields")
    unknown = sorted(set(raw) - _ENTRY_KEYS)
    if unknown:
        _fail(where, f"unknown field(s): {', '.join(unknown)}")
    prompt = raw.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        _fail(where, "prompt must be a non-empty string")
    name = raw.get("name", default_name)
    if not isinstance(name, str):
        _fail(where, "name must be a string")
    name = unicodedata.normalize("NFC", name.strip())
    if name and (not _NAME_RE.match(name) or name in (".", "..")):
        _fail(where, "name must be usable as a file name")
    return {"name": name, "prompt": prompt}


def parse_prompts_document(raw: Any, where: str = PROMPTS_FILENAME) -> list[dict[str, str]]:
    """Parse the multi-prompt document; version 1 is the only accepted schema."""
    if not isinstance(raw, dict):
        _fail(where, "document must be an object")
    unknown = sorted(set(raw) - {"version", "prompts"})
    if unknown:
        _fail(where, f"unknown field(s): {', '.join(unknown)}")
    if raw.get("version") != 1:
        _fail(where, "version must be 1")
    prompts = raw.get("prompts")
    if not isinstance(prompts, list):
        _fail(where, "prompts must be an array")
    return [
        validate_entry(entry, f"{where} entry {i + 1}", f"prompt_{i + 1:04d}")
        for i, entry in enumerate(prompts)
    ]


def is_multi_document(raw: Any) -> bool:
    """A version/prompts document is multi-entry under any file name."""
    return isinstance(raw, dict) and isinstance(raw.get("prompts"), list)


def parse_single_document(raw: Any, filename: str) -> dict[str, str]:
    stem = os.path.splitext(os.path.basename(filename))[0]
    return validate_entry(raw, filename, stem)


def _read_json(path: str) -> Any:
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PromptFormatError(f"{os.path.basename(path)}: cannot read JSON ({exc})") from exc


def list_prompt_files(directory: str) -> list[str]:
    """Prompt JSON files in merge order: prompts.json first, singles natural-sorted."""
    if not directory or not os.path.isdir(directory):
        return []
    try:
        names = [n for n in os.listdir(directory) if n.lower().endswith(".json")]
    except OSError:
        return []
    multi = [n for n in names if n.lower() == PROMPTS_FILENAME]
    singles = sorted(
        (n for n in names if n.lower() != PROMPTS_FILENAME), key=natural_sort_key
    )
    return multi + singles


def scan_prompt_directory(directory: str) -> list[dict[str, str]]:
    """Merge prompts.json and single-prompt JSON files; strict format or error."""
    items: list[dict[str, str]] = []
    for name in list_prompt_files(directory):
        path = os.path.join(directory, name)
        if not os.path.isfile(path):
            continue
        raw = _read_json(path)
        if name.lower() == PROMPTS_FILENAME or is_multi_document(raw):
            items.extend(parse_prompts_document(raw, name))
        else:
            items.append(parse_single_document(raw, name))
    return items


def encode_prompt_sequence(items: list[dict[str, str]]) -> str:
    return json.dumps(
        {"kind": PROMPT_KIND, "version": 1, "items": items}, ensure_ascii=False
    )


def decode_prompt_sequence(payload: Any) -> list[dict[str, str]] | None:
    """Return items for a prompt-sequence payload, None when it is not one."""
    raw = payload
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        try:
            raw = json.loads(text)
        except Exception:
            return None
    if not isinstance(raw, dict) or raw.get("kind") != PROMPT_KIND:
        return None
    if raw.get("version") != 1 or not isinstance(raw.get("items"), list):
        raise PromptFormatError("prompt sequence: unsupported version or items")
    return [
        validate_entry(entry, f"prompt sequence entry {i + 1}", f"prompt_{i + 1:04d}")
        for i, entry in enumerate(raw["items"])
    ]


def write_prompt_file(
    path: str, items: list[dict[str, str]], multi: bool | None = None
) -> list[dict[str, str]]:
    """Write entries validated first; multi form may be empty/new-named."""
    name = os.path.basename(path)
    if multi is None:
        multi = name.lower() == PROMPTS_FILENAME or len(items) != 1
    if multi:
        clean = [
            validate_entry(e, f"{name} entry {i + 1}", f"prompt_{i + 1:04d}")
            for i, e in enumerate(items)
        ]
        document: Any = {"version": 1, "prompts": clean}
    else:
        if len(items) != 1:
            _fail(name, "a single-prompt file holds exactly one entry")
        clean = [parse_single_document(items[0], name)]
        document = clean[0]
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(document, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    os.replace(tmp, path)
    return clean


_WINDOWS_RESERVED = {"con", "prn", "aux", "nul"} | {
    f"{prefix}{i}" for prefix in ("com", "lpt") for i in range(1, 10)
}


def split_prompt_file(
    directory: str, source_name: str, items: list[dict[str, str]]
) -> list[str]:
    """Split a multi-entry file into one single-prompt JSON per entry.

    Files are named ``<entry name>.json``. Every name and collision is
    validated and every file staged before any target appears; the
    original is deleted only after all targets are in place (or
    replaced, when an entry is named after the original file). Any
    failure rolls back targets created by this call, so the original
    and unrelated files are never partially lost or overwritten.
    """
    source = os.path.basename(str(source_name or ""))
    if not source.lower().endswith(".json") or source.lower() == ".json":
        _fail(source or "prompt file", "a .json file name is required")
    source_path = os.path.join(directory, source)
    if not os.path.isfile(source_path):
        _fail(source, "the original prompt file no longer exists")
    if not is_multi_document(_read_json(source_path)):
        _fail(source, "only a multi-entry prompt file can be split")
    if not items:
        _fail(source, "add at least one entry before splitting")

    clean: list[dict[str, str]] = []
    targets: list[str] = []
    seen: dict[str, int] = {}
    for i, raw in enumerate(items):
        where = f"{source} entry {i + 1}"
        if not isinstance(raw, dict) or not str(raw.get("name") or "").strip():
            _fail(where, "name is required when splitting into named files")
        entry = validate_entry(raw, where)
        name = entry["name"]
        if name != name.strip() or name.endswith((".", " ")):
            _fail(where, "name must not end with a dot or space")
        if name.split(".", 1)[0].casefold() in _WINDOWS_RESERVED:
            _fail(where, f"name {name!r} is reserved on Windows")
        target = f"{name}.json"
        if len(target) > 255:
            _fail(where, "name is too long for a file name")
        key = unicodedata.normalize("NFC", target).casefold()
        if key in seen:
            _fail(where, f"duplicate entry name {name!r} (entry {seen[key] + 1})")
        seen[key] = i
        clean.append(entry)
        targets.append(target)

    existing = {
        unicodedata.normalize("NFC", n).casefold(): n
        for n in os.listdir(directory)
    }
    source_key = unicodedata.normalize("NFC", source).casefold()
    for target in targets:
        key = unicodedata.normalize("NFC", target).casefold()
        if key in existing and key != source_key:
            _fail(source, f"{existing[key]} already exists; rename that entry or move the file first")

    token = uuid.uuid4().hex
    staged: list[str] = []
    created: list[str] = []
    try:
        for i, entry in enumerate(clean):
            stage = os.path.join(directory, f".iseq-split-{token}-{i}.tmp")
            staged.append(stage)
            with open(stage, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(entry, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
        # Non-original targets first via link (fails rather than
        # overwriting a file that appeared after validation); the
        # original is touched last, replaced or deleted.
        order = sorted(
            range(len(targets)),
            key=lambda i: targets[i].casefold() == source.casefold(),
        )
        for i in order:
            target_path = os.path.join(directory, targets[i])
            if targets[i].casefold() == source.casefold():
                os.replace(staged[i], target_path)
            else:
                os.link(staged[i], target_path)
                created.append(target_path)
                os.unlink(staged[i])
        if source.casefold() not in {t.casefold() for t in targets}:
            os.unlink(source_path)
    except BaseException:
        for path in created:
            try:
                os.unlink(path)
            except OSError:
                pass
        raise
    finally:
        for stage in staged:
            try:
                os.unlink(stage)
            except OSError:
                pass
    return targets


def join_prompt_files(
    directory: str,
    current_name: str,
    current_items: list[dict[str, str]],
    expected_files: list[str],
) -> list[str]:
    """Join every prompt JSON in a folder into ``prompts.json``.

    Entries keep merge order (``prompts.json`` first, other files
    natural-sorted); the current file's unsaved editor entries replace
    its on-disk entries, every other file is read and validated from
    disk. The expected file list must still match the folder exactly,
    so a file added or removed since the editor loaded is never
    silently joined or deleted. The joined document is staged and
    hard-link backups of every original are taken before anything
    changes; originals are deleted only after ``prompts.json`` is in
    place, and any failure restores every original from its backup.
    Returns the deleted original file names.
    """
    if not directory or not os.path.isdir(directory):
        _fail("prompt folder", "the prompt folder no longer exists")
    current = os.path.basename(str(current_name or ""))
    expected = [os.path.basename(str(name or "")) for name in expected_files or []]
    on_disk = list_prompt_files(directory)
    if len(on_disk) < 2:
        # A duplicate/stale join request can arrive after the first
        # join already collapsed the folder to prompts.json (for
        # example a second Save click while the first was in flight).
        # That end state is exactly what was asked for, so succeed
        # silently instead of surfacing a stale warning; never write
        # the stale current-file items over the joined document.
        if (len(expected) >= 2 and len(on_disk) == 1
                and on_disk[0].casefold() == PROMPTS_FILENAME):
            return []
        _fail(PROMPTS_FILENAME, "at least two prompt files are needed to join")
    if [n.casefold() for n in expected] != [n.casefold() for n in on_disk]:
        _fail(PROMPTS_FILENAME,
              "the prompt files changed on disk; reload before joining")
    if current.casefold() not in {n.casefold() for n in on_disk}:
        _fail(current or "prompt file", "the current prompt file no longer exists")

    merged: list[dict[str, str]] = []
    for name in on_disk:
        path = os.path.join(directory, name)
        if not os.path.isfile(path):
            _fail(name, "the prompt file no longer exists")
        raw = _read_json(path)
        # Validate the on-disk form even for the current file, whose
        # entries are then replaced by the editor's unsaved ones.
        if name.lower() == PROMPTS_FILENAME or is_multi_document(raw):
            disk_items = parse_prompts_document(raw, name)
        else:
            disk_items = [parse_single_document(raw, name)]
        if name.casefold() == current.casefold():
            if not isinstance(current_items, list):
                _fail(name, "items must be an array")
            disk_items = [
                validate_entry(entry, f"{name} entry {i + 1}",
                               f"prompt_{i + 1:04d}")
                for i, entry in enumerate(current_items)
            ]
        merged.extend(disk_items)
    if not merged:
        _fail(PROMPTS_FILENAME, "add at least one entry before joining")

    token = uuid.uuid4().hex
    stage = os.path.join(directory, f".iseq-join-{token}.tmp")
    backups: list[tuple[str, str]] = []  # (original path, backup path)
    target = os.path.join(directory, PROMPTS_FILENAME)
    try:
        with open(stage, "w", encoding="utf-8", newline="\n") as handle:
            json.dump({"version": 1, "prompts": merged}, handle,
                      ensure_ascii=False, indent=2)
            handle.write("\n")
        for i, name in enumerate(on_disk):
            backup = os.path.join(directory, f".iseq-join-{token}-{i}.bak")
            os.link(os.path.join(directory, name), backup)
            backups.append((os.path.join(directory, name), backup))
        try:
            os.replace(stage, target)
            for name in on_disk:
                if name.casefold() != PROMPTS_FILENAME:
                    os.unlink(os.path.join(directory, name))
        except BaseException:
            # Roll back: drop the joined file, restore any original
            # already deleted (or prompts.json already replaced) from
            # its hard-link backup, then re-raise.
            try:
                os.unlink(target)
            except OSError:
                pass
            for original, backup in backups:
                if not os.path.exists(original):
                    try:
                        os.link(backup, original)
                    except OSError:
                        pass
            raise
    finally:
        for _, backup in backups:
            try:
                os.unlink(backup)
            except OSError:
                pass
        try:
            os.unlink(stage)
        except OSError:
            pass
    return [n for n in on_disk if n.casefold() != PROMPTS_FILENAME]


# --- Generic external import: paste / CSV / JSON from any source ---

def _import_entries(raw_items: list[Any], where: str) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    for i, raw in enumerate(raw_items):
        if isinstance(raw, str):
            raw = {"prompt": raw}
        elif isinstance(raw, dict):
            # Accept common external keys; drop extras instead of rejecting.
            raw = {
                "name": raw.get("name") or raw.get("title") or "",
                "prompt": raw.get("prompt") or raw.get("text") or raw.get("content") or "",
            }
        items.append(validate_entry(raw, f"{where} entry {i + 1}", f"prompt_{i + 1:04d}"))
    return items


def parse_import_text(text: str, filename: str = "") -> list[dict[str, str]]:
    """Convert external prompts (JSON, CSV, or plain text) to our entries.

    JSON: our document, a {prompts:[...]} object, an array of strings or
    {name/title, prompt/text/content} objects, or one such object.
    CSV: a name,prompt header (either order) or plain two-column rows;
    a single column is prompts only. Plain text: entries separated by a
    line of ---, else blank-line blocks, else one prompt per line.
    """
    body = str(text or "").strip("\ufeff \t\r\n")
    if not body:
        _fail("import", "nothing to import")
    lower = filename.lower()
    if lower.endswith(".json") or body[0] in "[{":
        try:
            raw = json.loads(body)
        except json.JSONDecodeError as exc:
            _fail("import", f"cannot read JSON ({exc})")
        if isinstance(raw, dict) and isinstance(raw.get("prompts"), list):
            if raw.get("version") == 1 and set(raw) <= {"version", "prompts"}:
                return parse_prompts_document(raw, "import")
            return _import_entries(raw["prompts"], "import")
        if isinstance(raw, list):
            return _import_entries(raw, "import")
        if isinstance(raw, dict):
            return _import_entries([raw], "import")
        _fail("import", "JSON must be an object or an array")
    if lower.endswith(".csv") or ("," in body.splitlines()[0] and len(body.splitlines()) > 1):
        rows = [r for r in csv.reader(io.StringIO(body)) if any(c.strip() for c in r)]
        if rows:
            head = [c.strip().lower() for c in rows[0]]
            if "prompt" in head or "name" in head or "title" in head:
                pi = head.index("prompt") if "prompt" in head else 0
                ni = head.index("name") if "name" in head else head.index("title") if "title" in head else -1
                rows = rows[1:]
                return _import_entries(
                    [{"name": r[ni] if 0 <= ni < len(r) else "", "prompt": r[pi] if pi < len(r) else ""} for r in rows],
                    "import",
                )
            if all(len(r) >= 2 for r in rows):
                return _import_entries([{"name": r[0], "prompt": ",".join(r[1:])} for r in rows], "import")
            return _import_entries([r[0] for r in rows], "import")
    if re.search(r"(?m)^\s*-{3,}\s*$", body):
        parts = re.split(r"(?m)^\s*-{3,}\s*$", body)
    elif "\n\n" in body:
        parts = re.split(r"\n\s*\n", body)
    else:
        parts = body.splitlines()
    return _import_entries([p.strip() for p in parts if p.strip()], "import")


def prompt_signature(items: list[dict[str, str]]) -> str:
    """Stable signature of a prompt sequence for checkpoint change checks."""
    import hashlib

    lines = [f"{e.get('name', '')}\x00{e.get('prompt', '')}" for e in items]
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest() if lines else ""
