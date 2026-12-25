// Fit each axis independently so long histories don't collapse adjacent lanes.
// Keep the projection stable while panning and zooming. SVG clips offscreen edges.
export function minimapAxis(
  min: number, max: number, size: number, board: number, offset: number, zoom: number,
) {
  const scale = (size - 16) / Math.max(max - min, board, 1);
  const origin = size / 2 - ((min + max) / 2) * scale;
  const project = (world: number) => origin + world * scale;
  return {
    scale,
    project,
    unproject: (pixel: number) => (pixel - origin) / scale,
    start: project(-offset / zoom),
    length: (board / zoom) * scale,
  };
}
