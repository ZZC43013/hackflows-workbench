import {
  bboxToPixels,
  clampBbox,
  containRect,
  pointInRect,
  severityColor,
  severityLabel,
} from './vision-geometry.mjs';

/**
 * Draws the validated analysis findings over the live video.
 *
 * The canvas is positioned exactly over the video *content* area, computed with
 * object-fit: contain semantics, so aspect ratio, scaling and letterboxing are
 * all accounted for.  All model coordinates are normalised 0..1000.
 */
export class OverlayController {
  constructor({ stage, video, canvas, onSelect }) {
    this.stage = stage;
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelect = onSelect || (() => {});
    this.activeFindings = [];
    this.pinned = null;
    this.selectedFindingId = null;
    this.pulseUntil = 0;
    this._raf = 0;
    this._pulseStart = 0;
    this._bind();
  }

  _bind() {
    this._onResize = () => this.layout();
    this._onMeta = () => this.layout();
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(this._onResize);
      this._resizeObserver.observe(this.stage);
    } else {
      window.addEventListener('resize', this._onResize);
    }
    this.video.addEventListener('loadedmetadata', this._onMeta);
    this.video.addEventListener('resize', this._onMeta);
    this.canvas.addEventListener('click', (event) => this._handleClick(event));
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    else window.removeEventListener('resize', this._onResize);
    this.video.removeEventListener('loadedmetadata', this._onMeta);
    this.video.removeEventListener('resize', this._onMeta);
  }

  /** Compute the fitted content rect and place the overlay canvas over it. */
  layout() {
    const stageW = this.stage.clientWidth;
    const stageH = this.stage.clientHeight;
    const videoW = this.video.videoWidth || 16;
    const videoH = this.video.videoHeight || 9;
    const rect = containRect(stageW, stageH, videoW, videoH);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    Object.assign(this.canvas.style, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    const pixelW = Math.max(1, Math.round(rect.width * dpr));
    const pixelH = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }
    this.rect = { x: 0, y: 0, width: rect.width, height: rect.height };
    this.dpr = dpr;
    this.draw();
  }

  setActiveFindings(findings) {
    this.activeFindings = Array.isArray(findings) ? findings : [];
    this.draw();
  }

  /** Pin one analysis record to the overlay (null returns to live findings). */
  setPinned(analysis, meta = {}) {
    this.pinned = analysis ? { analysis, ...meta } : null;
    if (!analysis) this.selectedFindingId = null;
    this.draw();
  }

  selectFinding(id) {
    this.selectedFindingId = id || null;
    this._pulseStart = performance.now();
    this.pulseUntil = this._pulseStart + 1400;
    this._animate();
    this.draw();
  }

  _sources() {
    const source = [];
    // Live active anomalies are always visible.
    for (const finding of this.activeFindings) {
      source.push({ finding, mode: 'active' });
    }
    // A pinned question/history record is drawn additionally, dashed.
    if (this.pinned && this.pinned.analysis) {
      const findings = Array.isArray(this.pinned.analysis.findings) ? this.pinned.analysis.findings : [];
      const activeIds = new Set(this.activeFindings.map((item) => item.id));
      for (const finding of findings) {
        source.push({ finding, mode: 'pinned', duplicate: activeIds.has(finding.id) });
      }
    }
    return source;
  }

  draw() {
    if (!this.ctx || !this.rect) return;
    const { ctx } = this;
    ctx.setTransform(this.dpr || 1, 0, 0, this.dpr || 1, 0, 0);
    ctx.clearRect(0, 0, this.rect.width, this.rect.height);
    const now = performance.now();
    // Draw pinned (background) first, active findings on top.
    const sources = this._sources().sort((a, b) => (a.mode === 'pinned' ? -1 : 1) - (b.mode === 'pinned' ? -1 : 1));
    for (const { finding, mode } of sources) {
      const pixels = bboxToPixels(finding.bbox, this.rect);
      if (!pixels) continue;
      const selected = finding.id && finding.id === this.selectedFindingId;
      this._drawFinding(finding, pixels, mode, selected, now);
    }
    if (!this._sources().some((item) => item.finding.bbox)) {
      // Keep the canvas empty when there is nothing locatable.
    }
  }

  _drawFinding(finding, rect, mode, selected, now) {
    const { ctx } = this;
    const color = severityColor(finding.severity);
    const dashed = mode === 'pinned';
    const lineWidth = selected ? 3 : dashed ? 1.6 : 2.2;
    if (selected) {
      const elapsed = Math.min(1, (now - this._pulseStart) / 1400);
      const alpha = 0.28 * (1 - elapsed);
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    } else if (dashed) {
      ctx.fillStyle = 'rgba(86,182,255,0.06)';
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = color;
    ctx.setLineDash(dashed ? [7, 5] : []);
    ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(1, rect.width - 1), Math.max(1, rect.height - 1));
    ctx.setLineDash([]);

    // Label
    const confidence = typeof finding.confidence === 'number' ? Math.round(finding.confidence * 100) : null;
    const prefix = dashed ? '问答' : severityLabel(finding.severity);
    let label = `${prefix} · ${String(finding.title || '发现').slice(0, 26)}`;
    if (confidence !== null) label += ` · ${confidence}%`;
    ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", sans-serif';
    const textWidth = Math.min(ctx.measureText(label).width, Math.max(80, rect.width + 120));
    const labelH = 22;
    const labelW = textWidth + 14;
    let lx = Math.max(2, Math.min(rect.x, this.rect.width - labelW - 2));
    let ly = rect.y - labelH - 4;
    if (ly < 2) ly = Math.min(this.rect.height - labelH - 2, rect.y + 4);
    ctx.fillStyle = 'rgba(6,14,22,0.88)';
    roundRect(ctx, lx, ly, labelW, labelH, 5);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    roundRect(ctx, lx + 0.5, ly + 0.5, labelW - 1, labelH - 1, 5);
    ctx.stroke();
    ctx.fillStyle = '#eaf6ff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + 7, ly + labelH / 2 + 0.5);
  }

  _handleClick(event) {
    const bounds = this.canvas.getBoundingClientRect();
    const px = ((event.clientX - bounds.left) / bounds.width) * this.rect.width;
    const py = ((event.clientY - bounds.top) / bounds.height) * this.rect.height;
    const sources = this._sources().filter((item) => item.finding.bbox);
    // Prefer active findings, then pinned, topmost last.
    for (let index = sources.length - 1; index >= 0; index -= 1) {
      const { finding } = sources[index];
      const rect = bboxToPixels(finding.bbox, this.rect);
      if (rect && pointInRect(px, py, rect)) {
        this.selectFinding(finding.id);
        this.onSelect(finding, this.pinned);
        return;
      }
    }
  }

  _animate() {
    cancelAnimationFrame(this._raf);
    const tick = () => {
      this.draw();
      if (performance.now() < this.pulseUntil) {
        this._raf = requestAnimationFrame(tick);
      }
    };
    this._raf = requestAnimationFrame(tick);
  }
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

export { clampBbox };
