import { createContext, useContext, useState, type ReactNode, type RefCallback } from "react";
import { isHex } from "../lib/color";
import { createWarp, orbPalette, paintOrb, type Warp } from "../lib/sukiOrb";

// Oversample once for the largest mark. Smaller icons reuse the same animation.
const RESOLUTION = 180;
type Mark = { ctx: CanvasRenderingContext2D; visible: boolean; warp?: Warp; released: number };
const OrbRef = createContext<RefCallback<HTMLCanvasElement> | null>(null);

export function SukiOrbProvider({ children }: { children: ReactNode }) {
  const [attach] = useState(createOrbRef);
  return <OrbRef.Provider value={attach}>{children}</OrbRef.Provider>;
}

export function IconSuki() {
  return <canvas className="emp-suki-orb" ref={useContext(OrbRef)} width={RESOLUTION} height={RESOLUTION} aria-hidden="true" />;
}

/** Resolve host CSS colours as well as the hex values from the two colour wheels. */
function paletteFor(root: Element) {
  const style = getComputedStyle(root);
  function read(token: string) {
    const value = style.getPropertyValue(token).trim();
    if (isHex(value)) return value;
    const canvas = root.ownerDocument.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return "#" + [r, g, b].map((c) => c!.toString(16).padStart(2, "0")).join("");
  }
  return orbPalette(read("--emp-color-accent"), read("--emp-color-background"), read("--emp-color-strong"));
}

/** One animation clock per workspace. Only a mark under the pointer needs
 * its own simulation. Nothing ticks when all marks are out of view. */
function createOrbRef(): RefCallback<HTMLCanvasElement> {
  const marks = new Map<HTMLCanvasElement, Mark>();
  let palette: ReturnType<typeof orbPalette>;
  let visibility: IntersectionObserver;
  let theme: MutationObserver;
  let motion: MediaQueryList;
  let frame = 0, lastPaint = 0;
  const start = performance.now();

  function draw(now: number) {
    frame = 0;
    if (!motion.matches && now - lastPaint < 1000 / 30 - 1) {
      frame = requestAnimationFrame(draw);
      return;
    }
    let shared: HTMLCanvasElement | undefined;
    let active = false;
    for (const [canvas, mark] of marks) {
      if (!mark.visible) continue;
      active = true;
      const { ctx } = mark;
      if (mark.warp && !mark.warp.pointer && now - mark.released > 1800) mark.warp = undefined;
      if (!mark.warp && shared) {
        ctx.clearRect(0, 0, RESOLUTION, RESOLUTION);
        ctx.drawImage(shared, 0, 0);
      } else {
        paintOrb(ctx, palette, (now - start) / 1000 * 1.65, motion.matches, mark.warp);
        if (!mark.warp) shared = canvas;
      }
    }
    lastPaint = now;
    if (active && !motion.matches) frame = requestAnimationFrame(draw);
  }

  function repaint() {
    if (motion.matches) for (const mark of marks.values()) mark.warp = undefined;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  return (canvas) => {
    const root = canvas?.closest(".emp-root");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !root || !ctx) return;
    if (!marks.size) {
      motion = matchMedia("(prefers-reduced-motion: reduce)");
      motion.addEventListener("change", repaint);
      palette = paletteFor(root);
      theme = new MutationObserver(() => { palette = paletteFor(root); repaint(); });
      theme.observe(root, { attributes: true, attributeFilter: ["style", "data-tone"] });
      visibility = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const mark = marks.get(entry.target as HTMLCanvasElement);
          if (!mark) continue;
          mark.visible = entry.intersectionRatio >= 0.01;
          if (!mark.visible) mark.warp = undefined;
        }
        repaint();
      }, { threshold: 0.01 });
    }

    const mark: Mark = { ctx, visible: false, released: 0 };
    marks.set(canvas, mark);
    visibility.observe(canvas);
    const leave = () => {
      if (!mark.warp) return;
      mark.warp.pointer = mark.warp.last = null;
      mark.released = performance.now();
    };
    const move = (event: PointerEvent) => {
      if (motion.matches || event.pointerType === "touch" || event.buttons) return leave();
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      mark.warp ??= createWarp();
      mark.warp.pointer = {
        x: (event.clientX - box.left) * RESOLUTION / box.width,
        y: (event.clientY - box.top) * RESOLUTION / box.height,
      };
    };
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", leave);
    canvas.addEventListener("pointercancel", leave);
    return () => {
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("pointercancel", leave);
      visibility.unobserve(canvas);
      marks.delete(canvas);
      if (!marks.size) {
        visibility.disconnect();
        theme.disconnect();
        motion.removeEventListener("change", repaint);
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
  };
}
