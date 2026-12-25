export type Size = { width: number; height: number };

/** The largest undistorted view that fits. Never enlarge small files on open. */
export function fitScale(source: Size, space: Size) {
  if (source.width <= 0 || source.height <= 0 || space.width <= 0 || space.height <= 0) return 0;
  return Math.min(1, space.width / source.width, space.height / source.height);
}

/** Keep the point being inspected under the pointer (or the centre of the view). */
export function zoomOffset(scroll: number, position: number, factor: number, view: number, nextView: number) {
  return (scroll + position) * factor - position - (nextView - view) / 2;
}

export function screenSize(width: 390 | 1440, space: Size) {
  const screen = { width, height: width === 390 ? 844 : 900 };
  const scale = fitScale(screen, space);
  return { width: screen.width * scale, height: screen.height * scale };
}
