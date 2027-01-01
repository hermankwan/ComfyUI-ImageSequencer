# © 2027 Herman Kwan | Released under the MIT License
# modules/member_source.py
# Resolve the current member frame's source file from the prompt graph.
# @layer backend
# @version v1.1.0.20261227.1 | @date 2026-12-27 | Prompt-folder DIRECTORY is label-only; release comment polish

from __future__ import annotations

import json
import os
import unicodedata
from collections import deque
from typing import Any

from ..utils.helpers import normalize_dir
from .image_processor import ImageScanner, ImageSorter

# Queuer outputs are IMAGE_1..5, then INDEX, MAX_TOTAL, PROMPT.
_SLOT_BY_OUTPUT = {0: 1, 1: 2, 2: 3, 3: 4, 4: 5}
# Loader outputs are SEQUENCE, IMAGE, DIRECTORY, TOTAL, PROMPTS; only SEQUENCE (0)
# names per-frame source files, IMAGE (1) is a batch with no single source.
_LOADER_SEQUENCE_OUTPUT = 0
_LEGACY_LOADER_SEQUENCE_OUTPUT = 1


def _clean(raw: Any) -> str:
    text = str(raw or "").strip().strip('"').strip("'")
    return unicodedata.normalize("NFC", text.replace("\\", "/"))


def _is_hidden(path: str) -> bool:
    parts = [p for p in _clean(path).split("/") if p and p not in (".", "..")]
    return any(p == ".DS_Store" or p.startswith("._") or p == "__MACOSX" for p in parts)


def _scan_paths(directory: str, file_types: str, include_subfolders: bool,
                sort_order: str) -> list[str]:
    norm = normalize_dir(_clean(directory))
    if not norm or not os.path.isdir(norm):
        return []
    try:
        result = ImageScanner.scan(norm, file_types or "all", bool(include_subfolders))
        files = ImageSorter.sort(result.files, sort_order or "natural")
    except Exception:
        return []
    paths = []
    for item in files:
        path = os.path.abspath(os.path.expanduser(_clean(getattr(item, "path", str(item)))))
        if not _is_hidden(path) and os.path.isfile(path):
            paths.append(path.replace("\\", "/"))
    return paths


def _pick(paths: list[str], index: int) -> str:
    if not paths:
        return ""
    step = max(int(index or 0), 1)
    return paths[(step - 1) % len(paths)]


def resolve_directory_source(directory: str, index: int) -> str:
    """Pick the index-th image in a directory; a folder alone names no file."""
    return _pick(_scan_paths(directory, "all", False, "natural"), index)


def _link(value: Any) -> tuple[str, int] | None:
    if isinstance(value, (list, tuple)) and len(value) == 2:
        try:
            return str(value[0]), int(value[1])
        except (TypeError, ValueError):
            return None
    return None


def _find_queuer(prompt: dict, unique_id: Any,
                 input_names: tuple[str, ...]) -> tuple[str, int | None] | None:
    """Walk upstream from the image inputs to the Queuer and its feeding slot."""
    target = prompt.get(str(unique_id))
    if not isinstance(target, dict):
        return None
    inputs = target.get("inputs") if isinstance(target.get("inputs"), dict) else {}
    queue: deque[tuple[str, int]] = deque()
    for name in input_names:
        link = _link(inputs.get(name))
        if link:
            queue.append(link)
    seen: set[str] = set()
    while queue:
        node_id, out_slot = queue.popleft()
        entry = prompt.get(node_id)
        if not isinstance(entry, dict):
            continue
        if entry.get("class_type") == "ImageSeqQueuer":
            return node_id, _SLOT_BY_OUTPUT.get(out_slot)
        if node_id in seen:
            continue
        seen.add(node_id)
        node_inputs = entry.get("inputs") if isinstance(entry.get("inputs"), dict) else {}
        for value in node_inputs.values():
            link = _link(value)
            if link:
                queue.append(link)
    return None


def _sequence_paths(prompt: dict, queuer_inputs: dict, slot: int) -> list[str]:
    # New mixed slot first; legacy sequence_N keeps its old Loader slot index.
    if f"sequence_image_{slot}" in queuer_inputs:
        raw = queuer_inputs.get(f"sequence_image_{slot}")
        sequence_output = _LOADER_SEQUENCE_OUTPUT
    elif f"sequence_{slot}" in queuer_inputs:
        raw = queuer_inputs.get(f"sequence_{slot}")
        sequence_output = _LEGACY_LOADER_SEQUENCE_OUTPUT
    else:
        return []
    link = _link(raw)
    if link:
        loader = prompt.get(link[0])
        if not isinstance(loader, dict) or loader.get("class_type") != "ImageSeqLoader":
            return []
        # A Loader IMAGE batch has no per-frame source file; never rescan
        # its directory as if the slot carried a sequence.
        if link[1] != sequence_output:
            return []
        inputs = loader.get("inputs") if isinstance(loader.get("inputs"), dict) else {}
        directory = inputs.get("directory")
        if not isinstance(directory, str):
            return []
        return _scan_paths(
            directory,
            str(inputs.get("file_types") or "all"),
            bool(inputs.get("include_subfolders")),
            str(inputs.get("sort_order") or "natural"),
        )
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except Exception:
            return []
    elif isinstance(raw, (list, dict)):
        parsed = raw
    else:
        return []
    items = parsed if isinstance(parsed, list) else parsed.get("items") if isinstance(parsed, dict) else []
    paths = []
    for item in items or []:
        if isinstance(item, dict):
            path = _clean(item.get("path") or item.get("full_path") or "")
            if not path and item.get("source_dir") and item.get("filename"):
                path = _clean(os.path.join(str(item["source_dir"]), str(item["filename"])))
        elif isinstance(item, str):
            path = _clean(item)
        else:
            continue
        if path and os.path.isfile(path):
            paths.append(os.path.abspath(path).replace("\\", "/"))
    return paths


def resolve_member_source_path(prompt: Any, unique_id: Any,
                               input_names: tuple[str, ...],
                               fallback_index: int = 0) -> str:
    """Current frame source file for a member node, independent of any
    directory wiring: Queuer slot affinity + Loader sequence + index wrap."""
    if not isinstance(prompt, dict) or unique_id is None:
        return ""
    found = _find_queuer(prompt, unique_id, input_names)
    if not found:
        return ""
    queuer_id, slot = found
    queuer = prompt.get(queuer_id) or {}
    inputs = queuer.get("inputs") if isinstance(queuer.get("inputs"), dict) else {}
    raw_index = inputs.get("index")
    index = int(raw_index) if isinstance(raw_index, (int, float)) and not isinstance(raw_index, bool) else int(fallback_index or 0)
    slots = [slot] if slot else []
    slots += [s for s in (1, 2, 3, 4, 5) if s not in slots]
    for candidate in slots:
        paths = _sequence_paths(prompt, inputs, candidate)
        if paths:
            # A known feeding slot with an empty sequence names no file;
            # only an unknown slot may fall through to the primary sequence.
            if slot and candidate != slot:
                return ""
            return _pick(paths, index)
    return ""


def directory_input_is_prompt_folder(prompt: Any, unique_id: Any,
                                     directory: Any,
                                     input_name: str = "directory") -> bool:
    """True when DIRECTORY is wired from a Loader and carries its prompt folder.

    Pure txt2img wires the prompt folder through DIRECTORY as a source-folder
    label; it must never be scanned for a stray image to call the source.
    """
    clean = _clean(directory).rstrip("/")
    if not clean or not isinstance(prompt, dict) or unique_id is None:
        return False
    target = prompt.get(str(unique_id))
    inputs = target.get("inputs") if isinstance(target, dict) else None
    link = _link(inputs.get(input_name)) if isinstance(inputs, dict) else None
    if not link or link[1] != 2:
        return False
    loader = prompt.get(link[0])
    if not isinstance(loader, dict) or loader.get("class_type") != "ImageSeqLoader":
        return False
    loader_inputs = loader.get("inputs") if isinstance(loader.get("inputs"), dict) else {}
    prompt_dir = _clean(loader_inputs.get("prompt_directory")).rstrip("/")
    return bool(prompt_dir) and prompt_dir.casefold() == clean.casefold()


def resolve_source_path(directory: Any, prompt: Any, unique_id: Any,
                        input_names: tuple[str, ...], index: int,
                        directory_is_label_only: bool = False) -> str:
    """Exact file path wins; a directory (or nothing) falls back to member
    inference, then to picking the index-th file in that directory. A
    label-only directory (pure-txt2img prompt folder) names no source file."""
    clean = _clean(directory)
    if clean and os.path.isfile(clean):
        return os.path.abspath(clean).replace("\\", "/")
    member = resolve_member_source_path(prompt, unique_id, input_names, index)
    if member:
        return member
    if clean and os.path.isdir(clean) and not directory_is_label_only:
        return resolve_directory_source(clean, index)
    return ""


def resolve_member_prompt(prompt: Any, unique_id: Any,
                          input_names: tuple[str, ...],
                          fallback_index: int = 0) -> dict[str, str]:
    """Current prompt entry for a member node via Queuer prompt slot wrap."""
    from .prompt_sequence import decode_prompt_sequence, scan_prompt_directory

    empty = {"name": "", "prompt": ""}
    if not isinstance(prompt, dict) or unique_id is None:
        return empty
    found = _find_queuer(prompt, unique_id, input_names)
    if not found:
        return empty
    queuer = prompt.get(found[0]) or {}
    inputs = queuer.get("inputs") if isinstance(queuer.get("inputs"), dict) else {}
    raw_index = inputs.get("index")
    index = int(raw_index) if isinstance(raw_index, (int, float)) and not isinstance(raw_index, bool) else int(fallback_index or 0)
    raw = inputs.get("prompts", inputs.get("prompt_sequence"))
    items: list[dict[str, str]] = []
    link = _link(raw)
    try:
        if link:
            loader = prompt.get(link[0])
            if isinstance(loader, dict) and loader.get("class_type") == "ImageSeqLoader":
                loader_inputs = loader.get("inputs") if isinstance(loader.get("inputs"), dict) else {}
                directory = loader_inputs.get("prompt_directory")
                if isinstance(directory, str) and directory.strip():
                    items = scan_prompt_directory(normalize_dir(_clean(directory)))
        elif raw is not None:
            items = decode_prompt_sequence(raw) or []
    except Exception:
        return empty
    if not items:
        return empty
    return items[(max(index, 1) - 1) % len(items)]
