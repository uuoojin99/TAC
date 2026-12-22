import { useState, type CSSProperties, type PointerEvent } from "react";

/** How much of a dragged dialog stays on screen, in pixels. */
const KEEP = 60;

/**
 * Lets a dialog be moved by dragging its title bar: put `handle` on the
 * title bar and `style` on the dialog. Buttons and fields in the title bar
 * still work, and the dialog can't be dragged out of the window.
 */
export function useDialogDrag(): {
  style: CSSProperties | undefined;
  handle: { onPointerDown: (e: PointerEvent<HTMLElement>) => void; className: string };
} {
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest("button, input, select, textarea, a")) return;
    const dialog = e.currentTarget.closest<HTMLElement>("[role=dialog]");
    if (!dialog) return;
    e.preventDefault();
    const box = dialog.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY };
    const base = offset;
    // Limits of the movement so the title bar stays reachable.
    const dx = { min: KEEP - box.right, max: window.innerWidth - KEEP - box.left };
    const dy = { min: -box.top, max: window.innerHeight - KEEP - box.top };
    const clamp = (v: number, r: { min: number; max: number }) =>
      Math.min(Math.max(v, r.min), r.max);
    const move = (ev: globalThis.PointerEvent) => {
      setOffset({
        x: base.x + clamp(ev.clientX - from.x, dx),
        y: base.y + clamp(ev.clientY - from.y, dy),
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return {
    style:
      offset.x || offset.y ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined,
    handle: { onPointerDown, className: "drag-handle" },
  };
}
