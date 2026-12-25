import { useLayoutEffect, useState } from "react";

/** Observe the space reserved for content, independently of the scaled child. */
export function useSpace() {
  const [element, ref] = useState<HTMLDivElement | null>(null);
  const [space, measure] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const update = () => measure({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [element]);
  return [ref, space] as const;
}
