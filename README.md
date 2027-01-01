# ComfyUI ImageSequencer

![Version](https://img.shields.io/badge/version-1.1.3-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)

**All-purpose batch image generation for ComfyUI:
text-to-image and image-to-image in one workflow.**
Image sequences, single/batch reference images, and prompt
sequences are stepped together — scan, generate, inspect,
time, and save in one graph.

> **Headline feature — checkpoint resume.** Long batches
> survive refresh, reopen, and even a crash. Interrupt,
> save a checkpoint, resume at the next unfinished frame.

![ImageSequencer txt2img batch workflow](assets/imgseq_single_instance_pure_prompts.png)

## Need batch video instead?

Try [ComfyUI-VideoSequencer](https://github.com/hermankwan/ComfyUI-VideoSequencer),
the sister pack for batch video generation: first/last-frame
and reference-video segments stepped by prompt sequences,
with the same checkpoint resume, preview, timing, and saving.
Both packs can be installed together (separate `vseq`
namespace).

## What it can run

One Queuer drives every combination, all with checkpoint
resume, Hold, Viewer review, Timer, and Saver naming/history.
The longest slot sets the total; shorter slots **wrap**.

| Reference images | Prompts | Typical use |
|---|---|---|
| none | single / sequence | Pure txt2img, model/style testing |
| single | single | One-off edit, tuning with Hold |
| single | sequence | One character/product × many scenes or outfits |
| sequence | single | Batch-edit a whole folder, one instruction |
| sequence | sequence | Paired or wrapping image × prompt batches |
| multiple singles | single | Multi-reference edit (character + clothing + scene) |
| multiple singles | sequence | Fixed reference set × many instructions |
| multiple sequences | single | Aligned multi-reference sequences |
| multiple sequences | sequence | Full orchestration: every slot wraps to the longest |

![ImageSequencer multi-reference image-edit workflow](assets/imgseq_multi_instance_image_edit_prompts.png)

## Quick start

Right-click the canvas → `image/sequencer`, or search `ImageSeq`.

| Wire | From → To |
|---|---|
| Images | Loader `SEQUENCE` or `IMAGE` → Queuer `sequence / image_1` (more Loaders → `image_2` … `image_5`) |
| Prompts | Loader `PROMPTS` → Queuer `prompts` |
| To your model | Queuer `IMAGE_1` … `IMAGE_5` / `PROMPT` → model inputs |
| Preview | Model output → Viewer `image_a` (original → `image_b` for A/B) |
| Save | Viewer `IMAGE` (or model output) → Saver `images` |
| Source folder | Loader `DIRECTORY` → Viewer `directory` and Saver `directory` (source name / `%source_folder`) |
| Progress | Queuer `MAX_TOTAL` → Timer `total_counts`; Queuer `INDEX` → Saver `index` |

Then press **Queue all** on the Queuer.

## The five nodes

| Node | What it does | Guide |
|---|---|---|
| **ImageSeq Loader** | Loads image folders/files and a prompt sequence | [EN](docs/imgseq_loader_user_guide_en.md) \| [CN](docs/imgseq_loader_user_guide_cn.md) |
| **ImageSeq Queuer** | Steps five image slots + prompts, wraps, holds checkpoints | [EN](docs/imgseq_queuer_user_guide_en.md) \| [CN](docs/imgseq_queuer_user_guide_cn.md) |
| **ImageSeq Viewer** | Filmstrip review, A/B wipe/toggle, Keep/Rework/Reject flags | [EN](docs/imgseq_viewer_user_guide_en.md) \| [CN](docs/imgseq_viewer_user_guide_cn.md) |
| **ImageSeq Timer** | Compute / total clocks and ETA, `[x / N]` progress | [EN](docs/imgseq_timer_user_guide_en.md) \| [CN](docs/imgseq_timer_user_guide_cn.md) |
| **ImageSeq Saver** | Templated saving, embedded info, history and REPORT | [EN](docs/imgseq_saver_user_guide_en.md) \| [CN](docs/imgseq_saver_user_guide_cn.md) |

## Member vs generic

- **Connected to a Queuer = member.** State lives in the
  workflow snapshot and follows checkpoint resume and Reset.
- **Unconnected = generic.** A standalone node; no snapshot
  read or written, Queuer Reset does not touch it.
- Member parameters (Saver settings, Viewer A/B mode, …)
  are snapshot-authoritative: reopening an unsaved workflow
  restores your last values; 💾 freezes them, 🚩 restores
  the frozen copy, Reset returns to the widget values.

## Checkpoint resume

| Control | Effect |
|---|---|
| **Queue all** | Run frame by frame to the end |
| Interrupt | Stop. Finished frames stay saved |
| 💾 Save checkpoint | Freeze progress, lists, prompts, member parameters |
| 🚩 Load checkpoint | Restore; Queue all resumes at the next frame |
| **Hold** | Rerun the current frame without advancing (tuning) |
| **Reset** | Clear checkpoint and member state. Never deletes saved images |

- Resume works after refresh, reopen, or crash.
- Sharing a workflow shares no file lists and no snapshot.
- Copy / Save As forks a fresh identity (no checkpoint
  inherited); renaming keeps identity and checkpoint.
- Prompt Clear is two-stage: first Clear parks prompts as
  pending (Reload or 🚩 restores); Clear again removes them
  permanently, and resume then blocks instead of running
  with an empty prompt.

## Prompt sequences

- Prompt JSON lives in its own editor-chosen folder,
  separate from the image folder.
- Strict `{name, prompt}` entries, multi-line supported.
  Every top-level JSON in the folder merges into one
  sequence (`prompts.json` first, then natural sort).
- Built-in editor: in-node table + expand window, import
  from paste or `.txt` / `.csv` / `.json`, split/join files,
  reload after external edits.
- `name` names the saved image (`%prompt_name`).
- Ready-made templates ship in `prompts/` (character
  turnaround, outfit and background variations, expression
  sheet, product angles, txt2img model compare) — see
  [prompts/README.md](prompts/README.md) for wiring.

Details: [Loader guide](docs/imgseq_loader_user_guide_en.md).

## Example workflows

In `example_workflows/`, using **only ComfyUI native nodes**
besides ImageSequencer — no model download needed:

| File | Shows |
|---|---|
| `imgseq_single_instance_example.json` | Pure txt2img: prompt sequence only, native placeholder scene, prompt text strip, Saver naming from prompt `name` |
| `imgseq_multi_instance_example.json` | Img2img mixed slots: image sequence + prompts + reference image, wrap, A/B, two Savers |

Each opens with a **Start here** note. To go real, replace
the native placeholder chain with your model chain.

## Installation

> **Dependencies:** `aiohttp` and `Pillow` (declared in
> `pyproject.toml`; both normally ship with ComfyUI).
> `torch` and `numpy` come with ComfyUI itself.
> No `requirements.txt` step is needed.

> **Compatibility:** Developed and tested on ComfyUI
> 0.46–0.50, in both the legacy canvas and Nodes 2.0
> (Vue) renderers.

### Method 1: Via ComfyUI-Manager (Recommended)

1. Open ComfyUI and click on **Manager** in the menu.
2. Select **Custom Nodes Manager**.
3. Search for `ComfyUI-ImageSequencer`.
4. Click **Install** and restart your ComfyUI.

### Method 2: Manual Installation (Git Clone)

1. Navigate to your ComfyUI `custom_nodes` directory:

   ```bash
   cd ComfyUI/custom_nodes
   ```

2. Clone this repository:

   ```bash
   git clone https://github.com/hermankwan/ComfyUI-ImageSequencer
   ```

3. Restart your ComfyUI instance.

## Upgrading

- Have a saved checkpoint? Keep your existing nodes and
  resume as usual — checkpoints carry over.
- No checkpoint? Delete old ImageSequencer nodes and add
  fresh ones instead of relying on old-workflow migration.

## Common problems

| Problem | Fix |
|---|---|
| Resume blocked after clearing prompts | Reload the prompts, or Reset the checkpoint |
| Shorter slot repeats images/prompts | That is wrap: the longest slot sets the total |
| Saved name is the prompt name, not a file | Pure txt2img has no source file; `%prompt_name` names it |
| `%source_folder` empty | Files picked individually have no source folder; the layer collapses |
| Timer shows `[0/0]` | Wire Queuer `MAX_TOTAL` to `total_counts`, or set it by hand |

## Notes

- Ports use standard types (`IMAGE`, `STRING`, `INT`) except
  `SEQUENCE`, a JSON list string consumed by the Queuer.
  A plain JSON array of paths is also accepted as a sequence.
- Saver Status fields are per node (right-click to choose);
  `config/saver_infofields.json` only templates new nodes.
- Security: treat any ComfyUI instance exposed beyond
  localhost as trusted-network only.

## Changelog

Release history: [CHANGELOG.md](CHANGELOG.md).

## License

Released under the [MIT License](LICENSE).

## Support

These nodes are free and open source. If they save you time, you can [buy me a coffee on Ko-fi](https://ko-fi.com/hermankwan). Thank you!

[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-ff5f5f?logo=ko-fi&logoColor=white)](https://ko-fi.com/hermankwan)
