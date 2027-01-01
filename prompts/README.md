# Prompt templates

Ready-made prompt sequences for the most common batch jobs.
Each template is one subfolder holding one `prompts.json`
(6 entries, strict `{name, prompt}` format).

Load **one subfolder at a time** in the Loader prompt editor:
every top-level JSON in the chosen folder merges into one
sequence, so keep different templates in different folders.
The `prompts.json` in this folder itself is a small mixed
txt2img example; choosing this `prompts/` folder loads only
that example, not the templates below.

## Templates

| Folder | Use | Reference images |
|---|---|---|
| `01-character-turnaround` | Same character from front, three-quarter, side, back, plus a face close-up — reference sheets for consistent characters | 1 character image |
| `02-outfit-variations` | Same person, same pose, six outfits: business, casual, evening, winter, sport, hanfu | 1 person image |
| `03-background-variations` | Same person and pose in six places: café, beach, office, mountains, neon street, studio | 1 person image |
| `04-expression-sheet` | Head-and-shoulders expression set: neutral, smile, laughing, serious, surprised, thinking | 1 person image |
| `05-product-angles` | Same product from front, three-quarter, side, back, in use, and a hero advertising shot | 1 product image |
| `06-txt2img-model-compare` | Pure txt2img set — portrait, landscape, interior, product, animal, night street — for comparing models on identical prompts | None |

## Wiring: image-edit templates (01–05)

1. **Loader**: set `output_method` to `image` and load the
   one reference image. Connect `IMAGE` to the Queuer's
   `sequence / image_1`, and on to your image-edit model's
   first image input.
2. In the same Loader's prompt editor, open the template
   subfolder and load its `prompts.json`. Connect `PROMPTS`
   to the Queuer's `prompts`; connect the Queuer's `PROMPT`
   to the model's positive prompt.
3. Leave the Queuer `total` unconnected: the longest slot
   (the 6 prompts) sets the total, and the single reference
   image repeats every frame (wrap) — one image × all prompts.
4. Name saved files with `%prompt_name` in the Saver, so
   each result is named after its entry, for example
   `turnaround_03_side_profile`.

Variant for `02-outfit-variations`: to copy outfits from
reference images instead of the written descriptions, add a
second Loader with `output_method` set to `sequence`, load
the outfit images, connect it to `sequence / image_2`, and
edit the prompts to take the outfit from image 2. Unequal
counts wrap.

## Wiring: pure txt2img (06)

Load only the template's `prompts.json` in the Loader (no
images), `PROMPTS` → Queuer `prompts`, Queuer `PROMPT` →
your txt2img model's positive prompt. To compare models,
keep the prompts fixed, swap only the model chain, and give
each round its own Saver suffix (for example `_krea`,
`_qwen`, `_zimage`); the Timer shows each round's total time.

## Notes

- Prompts are written in English for instruction-style image
  editors (Qwen Image Edit and similar: "Use image 1 as…").
  Most other edit models accept them as they are.
- Consistency templates (01, 04) work best from a clear,
  unobstructed front reference. Side and back views drift
  most: use Hold to re-run one frame with a new seed, or
  Flag the frames you want to redo.
- Edit entries in the Loader prompt editor (in-node or the
  expand window), or copy a template folder and make it your
  own. Keep `name` short and file-name friendly — it becomes
  the saved image name via `%prompt_name`.
- One shared negative prompt goes straight from your usual
  negative-prompt node to the model's negative input; it does
  not need a sequence. For a negative-prompt *sequence*, load
  it in a second Loader.
