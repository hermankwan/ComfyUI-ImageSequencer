# ImageSeq Timer — User Guide

![ImageSeq Timer node UI](../assets/imgseq_timer_ui.png)

## What it does

Batch clock and progress: `[x / N]` frames done, elapsed
time, estimated remaining time. LED display with
`ETA | COMPUTE | TOTAL` tabs and selectable LED colour.
Works queue-driven or standalone in any workflow.

## Inputs and outputs

| Port | Meaning |
|---|---|
| `total_counts` (in) | Frame total. Wire Queuer `MAX_TOTAL`, Loader `TOTAL`, any count, or set by hand |
| `passthrough` (in, optional) | Anything; passed through unchanged |
| `PASSTHROUGH` (out) | The passthrough value, so the Timer can sit mid-chain |

Passthrough never affects member detection or snapshots.
No image wire is required: drop it into an existing graph
without changing sampling or image wiring.

## The three clocks

| Mode | Counts |
|---|---|
| `COMPUTE` | Real execution time only; pausable in generic mode |
| `TOTAL` | Wall clock, including queueing and `delay_sec` cooling |
| `ETA` | Estimated remaining time. `--:--:--` until the first frame finishes |

ETA blends the cumulative per-frame average with the latest
frame cost (30% history + 70% latest). Checkpoint resume
seeds from history. A `FINALIZING` state covers downstream
nodes finishing their last step.

## Member vs generic

| | Member (wired from Queuer `MAX_TOTAL`) | Generic (anything else) |
|---|---|---|
| Counting | Follows the Queuer batch, resume included | Counts prompts containing itself |
| Pause / reset clicks | Disabled, so checkpoints stay trustworthy | Enabled (below) |
| Snapshot | Clocks/count stored; denominator follows the Queuer | Not stored |

Generic counting:

| Wiring | Behaviour |
|---|---|
| Unwired, `total_counts` = 0 | Starts `[0/0]`; a direct run jumps the value to `1` and keeps it, counting `[1/1]` |
| Manual `N > 0` | Counts `[0/N]` → `[N/N]`, then a new round. Value kept as set; set back to 0 returns `[0/0]` |
| Directly from Loader `TOTAL` | Follows the Loader count. `sequence` counts per frame; `image` batch shows full `[N/N]` while running, ETA stays `--:--:--` |
| Any third-party count | Counts per prompt `[x/N]`. Wired value never rewrites your manual value; disconnect falls back to it |

Connecting `total_counts` by hand while interrupted or
completed re-initialises the Timer for a new run. Links
restored with the workflow do not, so reopening never
clears a checkpoint.

## Clicks (generic mode)

| Action | Result |
|---|---|
| Click tabs / colour swatches | Switch clock / LED colour |
| Single-click clock in `COMPUTE` | Pause / resume COMPUTE. TOTAL keeps running; counting unaffected |
| Double-click clock | Reset all three clocks. While running, `[x / N]` keeps advancing; when stopped, clocks and count clear together |

Counting is decoupled from the clocks: pausing or resetting
clocks never changes `[x / N]`. After a running reset, ETA
samples only complete frames in the new clock window.

## Notes

- Status colour: grey idle `READY`, blue running, green
  completed, yellow interrupted, red error.
- Multiple Timers keep independent state.
