/** One zoom step of the whiteboard: the zoom buttons and one mouse-wheel notch. */
export const ZOOM_STEP = 1.2;

/**
 * Zoom factor of one Ctrl/⌘ + wheel event. Pinch gestures on a trackpad send
 * many small deltas and stay smooth; a mouse-wheel notch (about 100 px, or a
 * line or page in other delta modes) zooms one step instead of jumping from
 * 54 % to 148 %.
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  const max = Math.log(ZOOM_STEP);
  return Math.exp(Math.max(-max, Math.min(max, -px * 0.01)));
}
