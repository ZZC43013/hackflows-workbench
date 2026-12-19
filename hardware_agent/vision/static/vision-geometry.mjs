// Pure geometry helpers shared by the overlay and Node unit tests.

export const VIEWBOX = 1000;

/** Fit a video of videoW x videoH inside containerW x containerH (object-fit: contain). */
export function containRect(containerW, containerH, videoW, videoH) {
  const cw = Number(containerW) || 0;
  const ch = Number(containerH) || 0;
  const vw = Number(videoW) || 0;
  const vh = Number(videoH) || 0;
  if (cw <= 0 || ch <= 0) return { x: 0, y: 0, width: 0, height: 0 };
  if (vw <= 0 || vh <= 0) return { x: 0, y: 0, width: cw, height: ch };
  const scale = Math.min(cw / vw, ch / vh);
  const width = vw * scale;
  const height = vh * scale;
  return { x: (cw - width) / 2, y: (ch - height) / 2, width, height };
}

/** Validate/clamp a model bbox in the 0..1000 coordinate system. */
export function clampBbox(bbox) {
  if (!bbox || typeof bbox !== 'object') return null;
  const numbers = {};
  for (const key of ['x', 'y', 'width', 'height']) {
    const value = bbox[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    numbers[key] = value;
  }
  if (numbers.width <= 0 || numbers.height <= 0) return null;
  const x0 = Math.min(VIEWBOX, Math.max(0, numbers.x));
  const y0 = Math.min(VIEWBOX, Math.max(0, numbers.y));
  const x1 = Math.min(VIEWBOX, Math.max(0, numbers.x + numbers.width));
  const y1 = Math.min(VIEWBOX, Math.max(0, numbers.y + numbers.height));
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Map a 0..1000 bbox to pixels of a fitted video content rect. */
export function bboxToPixels(bbox, rect) {
  const clamped = clampBbox(bbox);
  if (!clamped || !rect) return null;
  return {
    x: rect.x + (clamped.x / VIEWBOX) * rect.width,
    y: rect.y + (clamped.y / VIEWBOX) * rect.height,
    width: (clamped.width / VIEWBOX) * rect.width,
    height: (clamped.height / VIEWBOX) * rect.height,
  };
}

export function pointInRect(px, py, rect) {
  return !!rect && px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
}

export const SEVERITY_META = {
  high: { color: '#ff5d5d', label: '高' },
  medium: { color: '#ffb020', label: '中' },
  low: { color: '#ffe066', label: '低' },
  info: { color: '#56b6ff', label: '信息' },
};

export function severityColor(severity) {
  return (SEVERITY_META[severity] || SEVERITY_META.info).color;
}

export function severityLabel(severity) {
  return (SEVERITY_META[severity] || SEVERITY_META.info).label;
}
