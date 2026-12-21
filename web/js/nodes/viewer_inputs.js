// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/viewer_inputs.js
// Shared ImageSeqViewer input checks, legacy slot migration, and internal step assignment.
// @layer engine
// @version v1.0.3.20261219.1 | @date 2026-12-17 | Stage 7.2 slim inputs: legacy slots pruned, step assigned internally

// Inputs removed in stage 7.2; old workflows may still carry these slots and links.
export const LEGACY_VIEWER_INPUTS = Object.freeze(["image_a_path", "image_b_path", "step"]);

// True only when the named input carries a link.
export function hasViewerInputConnected(node, name) {
  if (!node || !Array.isArray(node.inputs)) return false;
  const input = node.inputs.find((inp) => inp && inp.name === name);
  return Boolean(input && input.link != null);
}

// True only when both image_a and image_b inputs carry a link.
export function hasBothABInputsConnected(node) {
  return hasViewerInputConnected(node, "image_a") && hasViewerInputConnected(node, "image_b");
}

// Remove only the obsolete slots after configure; valid links are never touched.
export function pruneLegacyViewerInputs(node) {
  if (!node || !Array.isArray(node.inputs)) return [];
  const removed = [];
  // Walk backwards so slot indices stay valid while splicing.
  for (let slot = node.inputs.length - 1; slot >= 0; slot -= 1) {
    const input = node.inputs[slot];
    if (!input || !LEGACY_VIEWER_INPUTS.includes(input.name)) continue;
    try {
      if (input.link != null && typeof node.graph?.removeLink === "function") {
        node.graph.removeLink(input.link);
      } else if (input.link != null && typeof node.disconnectInput === "function") {
        node.disconnectInput(slot);
      }
    } catch (_) {
      // A stale legacy link must never block workflow restore.
    }
    try {
      if (typeof node.removeInput === "function") node.removeInput(slot);
      else node.inputs.splice(slot, 1);
    } catch (_) {
      node.inputs.splice(slot, 1);
    }
    removed.push(input.name);
  }
  return removed.reverse();
}

// Frame step comes from run state, never from a wired input.
export function resolveViewerExecutedStep({
  member = false,
  holdStep = 0,
  runStep = 0,
  nextStep = 1,
  messageStep = 0,
  maxExistingStep = 0,
} = {}) {
  const pos = (value) => {
    const n = Math.floor(Number(value) || 0);
    return n > 0 ? n : 0;
  };
  if (member) {
    // Hold and Queue-all events know the frame; a manual member run falls
    // back to the prompt-derived step the backend reports for that prompt.
    return pos(holdStep) || pos(runStep) || pos(messageStep) || pos(nextStep) || 1;
  }
  // Generic viewers append with an internal counter past every kept frame.
  return Math.max(pos(nextStep), pos(maxExistingStep) + 1, 1);
}
