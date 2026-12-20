// View transitions (C4 levels spec, Moving between views): on drill-in the selected box grows to fill the canvas
// over 220 ms (ease-out), then the inner view fades in over 120 ms. Going up plays it in reverse, ending with the box
// selected. With reduced motion on, and for jumps that aren't one level, views swap with a 120 ms crossfade.

export const GROW_MS = 220;
export const FADE_MS = 120;

export type TransitionKind = "in" | "out" | "fade";

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** The drawn node `id` on the canvas, as a rect relative to `canvas`; undefined when it isn't drawn or visible. */
function nodeRect(canvas: HTMLElement, id: string): DOMRect | undefined {
  const el = canvas.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  const c = canvas.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return undefined;
  return new DOMRect(r.left - c.left, r.top - c.top, r.width, r.height);
}

function overlay(canvas: HTMLElement): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "view-zoom";
  el.setAttribute("aria-hidden", "true");
  canvas.appendChild(el);
  return el;
}

const frame = (r: { x: number; y: number; width: number; height: number }) => ({
  left: `${r.x}px`,
  top: `${r.y}px`,
  width: `${r.width}px`,
  height: `${r.height}px`,
});
const full = (canvas: HTMLElement) => frame({ x: 0, y: 0, width: canvas.clientWidth, height: canvas.clientHeight });

const run = (a: Animation) => a.finished.then(
  () => undefined,
  () => undefined,
);

/**
 * Play a transition around `swap` (which changes the view). `arrived` resolves once the new view is laid out and
 * fitted; `box` is the node that grows (in) or that the view shrinks back into (out).
 */
export async function playTransition(opts: { canvas: HTMLElement; kind: TransitionKind; box?: string; swap(): void; arrived(): Promise<void> }): Promise<void> {
  const { canvas, swap, arrived } = opts;
  const flowEl = canvas.querySelector<HTMLElement>(".react-flow");
  const kind = reducedMotion() ? "fade" : opts.kind;
  if (!flowEl) return swap();

  if (kind === "in") {
    const from = opts.box ? nodeRect(canvas, opts.box) : undefined;
    if (!from) return playTransition({ ...opts, kind: "fade" });
    const box = overlay(canvas);
    Object.assign(box.style, frame(from));
    await run(box.animate([frame(from), full(canvas)], { duration: GROW_MS, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" }));
    flowEl.style.opacity = "0";
    swap();
    await arrived();
    flowEl.style.opacity = "";
    await Promise.all([
      run(flowEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-out" })),
      run(box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "ease-out", fill: "forwards" })),
    ]);
    box.remove();
    return;
  }

  if (kind === "out") {
    const box = overlay(canvas);
    Object.assign(box.style, full(canvas));
    await Promise.all([
      run(flowEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "ease-in", fill: "forwards" })),
      run(box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-in", fill: "forwards" })),
    ]);
    swap();
    await arrived();
    flowEl.getAnimations().forEach((a) => a.cancel());
    const to = opts.box ? nodeRect(canvas, opts.box) : undefined;
    if (to) await run(box.animate([full(canvas), frame(to)], { duration: GROW_MS, easing: "cubic-bezier(0.2, 0, 0, 1)", fill: "forwards" }));
    await run(box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS / 2, fill: "forwards" }));
    box.remove();
    return;
  }

  await run(flowEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS / 2, fill: "forwards" }));
  swap();
  await arrived();
  flowEl.getAnimations().forEach((a) => a.cancel());
  await run(flowEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS / 2 }));
}
