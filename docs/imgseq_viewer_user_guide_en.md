# ImageSeq Viewer — User Guide

![ImageSeq Viewer node UI](../assets/imgseq_viewer_ui.png)

## What it does

Reviews frames as they are generated: filmstrip, large
preview, A/B comparison, and Keep / Rework / Reject flags.
Passes `IMAGE` through.

## Inputs and outputs

| Port | Meaning |
|---|---|
| `image_a` (in) | Main image (model output) |
| `image_b` (in, optional) | Compare image (e.g. the original) |
| `directory` (in, optional) | Source folder, normally Loader `DIRECTORY` |
| `IMAGE` (out) | Passthrough of `image_a` |

Standard `IMAGE` tensors and `STRING` directory: works with
any upstream nodes, with or without a Queuer, even at the
very end of a chain. A finished batch still expands into
the filmstrip.

## Reviewing

| Action | Result |
|---|---|
| Click a filmstrip thumbnail | Show that frame large |
| Flag buttons | Mark **Keep** / **Rework** / **Reject**; badge shows on the thumbnail |
| Rerun the same frame | Replaces it in place; flag follows the frame |
| Right-click | Clear this Viewer, or clear all Viewer cache |

Flags are in-session review marks; they do not write
sidecar files by themselves.

## A/B compare

- Both `image_a` and `image_b` must be connected.
- Modes: **Off** / **Wipe** (drag divider) / **Toggle**
  (flip A/B). A and B are equals.
- Disconnecting either input disables A/B.

## Notes

- Connected to a Queuer = member: frames and A/B mode
  follow checkpoint resume; Queuer Reset clears member
  Viewers only.
- A member's A/B mode is snapshot-authoritative: 💾 freezes
  it, 🚩 restores it, Reset clears it.
- Generic Viewer starts at A/B Off; split ratio restores
  from local storage (default 0.5).
- Viewer needs no step wiring; frame position is internal.
