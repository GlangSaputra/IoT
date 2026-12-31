/**
 * Smart Box Hortikultura — High-DPI Canvas Multi-Series Chart & Radial Ring Engine
 * Zero external CDN dependencies required — works 100% offline & online!
 */

class TelemetryChartEngine {
  constructor(canvasId, tooltipId) {
    this.canvas = document.getElementById(canvasId);
    this.tooltip = document.getElementById(tooltipId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.data = [];
    this.series = [];
    this.hiddenKeys = new Set(['mq135_raw']); // Sembunyikan ADC mentah secara default di grafik utama agar bersih
    this.hoverIndex = -1;
    this.padding = { top: 24, right: 24, bottom: 36, left: 48 };

    if (this.canvas) {
      this._bindEvents();
    }
  }

  _bindEvents() {
    window.addEventListener('resize', () => this.render());

    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.data.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plotW = rect.width - this.padding.left - this.padding.right;
      if (plotW <= 0) return;

      const rel = Math.max(0, Math.min(1, (x - this.padding.left) / plotW));
      const idx = Math.round(rel * Math.max(0, this.data.length - 1));
      this.hoverIndex = idx;
      this.render();
      this._updateTooltip(idx, e.clientX - rect.left, e.clientY - rect.top, rect.width);
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.hoverIndex = -1;
      if (this.tooltip) this.tooltip.classList.add('hidden');
      this.render();
    });
  }

  toggleSeries(key) {
    if (this.hiddenKeys.has(key)) this.hiddenKeys.delete(key);
    else this.hiddenKeys.add(key);
    this.render();
  }

  isSeriesVisible(key) {
    return !this.hiddenKeys.has(key);
  }

  setData(items, sensors) {
    this.data = Array.isArray(items) ? items : [];
    this.series = (sensors || []).filter((s) => s.enabled);
    this.render();
  }

  _updateTooltip(idx, mouseX, mouseY, containerW) {
    if (!this.tooltip || idx < 0 || idx >= this.data.length) return;
    const item = this.data[idx];
    const activeSeries = this.series.filter((s) => !this.hiddenKeys.has(s.key));

    let html = `<div style="font-weight:700;margin-bottom:5px;font-family:var(--font-mono);font-size:0.73rem;">${item.timestamp || '--'}</div>`;
    for (const s of activeSeries) {
      const val = Number(item[s.key]);
      const formatted = Number.isFinite(val) ? val.toFixed(s.decimals ?? 2) : '--';
      html += `
        <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;margin:2px 0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            <i style="width:8px;height:8px;border-radius:50%;background:${s.color};display:inline-block;"></i>
            ${s.name}
          </span>
          <strong style="font-family:var(--font-mono);">${formatted} ${s.unit || ''}</strong>
        </div>`;
    }

    this.tooltip.innerHTML = html;
    this.tooltip.classList.remove('hidden');

    const tipW = 215;
    const left = mouseX + tipW + 24 > containerW ? Math.max(8, mouseX - tipW - 14) : mouseX + 14;
    const top = Math.max(10, mouseY - 24);
    this.tooltip.style.left = `${left}px`;
    this.tooltip.style.top = `${top}px`;
  }

  render() {
    if (!this.canvas || !this.ctx) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const pad = this.padding;
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const gridColor = isLight ? 'rgba(16, 185, 129, 0.13)' : 'rgba(148, 184, 168, 0.11)';
    const textColor = isLight ? '#4b6b5e' : '#7e9c90';

    ctx.clearRect(0, 0, W, H);

    // Draw horizontal gridlines (0% to 100% normalized scale + reference values)
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = textColor;

    const activeSeries = this.series.filter((s) => !this.hiddenKeys.has(s.key));

    if (!this.data.length || !activeSeries.length) {
      ctx.textAlign = 'center';
      ctx.font = '13px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Menunggu data telemetri ESP32 atau aktifkan Simulator Live...', W / 2, H / 2);
      ctx.restore();
      return;
    }

    // Compute per-series dynamic min/max for clear multi-scale visualization,
    // while showing primary series scale on left Y-axis
    const primary = activeSeries[0];
    const boundsMap = new Map();

    for (const s of activeSeries) {
      const vals = this.data.map((d) => Number(d[s.key])).filter((v) => Number.isFinite(v));
      let minV = vals.length ? Math.min(...vals) : 0;
      let maxV = vals.length ? Math.max(...vals) : 100;
      if (maxV - minV < 1) {
        minV -= 2;
        maxV += 2;
      } else {
        const margin = (maxV - minV) * 0.15;
        minV -= margin;
        maxV += margin;
      }
      boundsMap.set(s.key, { min: minV, max: maxV });
    }

    const primaryBounds = boundsMap.get(primary.key);
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const y = pad.top + plotH - ratio * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();

      const labelVal = primaryBounds.min + ratio * (primaryBounds.max - primaryBounds.min);
      ctx.textAlign = 'right';
      ctx.fillText(labelVal.toFixed(primary.decimals === 0 ? 0 : 1), pad.left - 8, y + 4);
    }

    // Draw X-axis timestamps
    const count = this.data.length;
    const labelCount = Math.min(6, count);
    ctx.textAlign = 'center';
    for (let i = 0; i < labelCount; i++) {
      const idx = count === 1 ? 0 : Math.round((i / Math.max(1, labelCount - 1)) * (count - 1));
      const x = pad.left + (count === 1 ? plotW / 2 : (idx / (count - 1)) * plotW);
      const rawTs = String(this.data[idx].timestamp || '');
      const timeOnly = rawTs.includes(' ') ? rawTs.split(' ')[1] : rawTs.slice(-8);
      ctx.fillText(timeOnly || `#${idx + 1}`, x, H - 11);
    }

    // Draw each active series curve
    for (const s of activeSeries) {
      const b = boundsMap.get(s.key);
      const pts = [];

      for (let i = 0; i < count; i++) {
        const val = Number(this.data[i][s.key]);
        if (!Number.isFinite(val)) continue;
        const x = pad.left + (count === 1 ? plotW / 2 : (i / (count - 1)) * plotW);
        const norm = (val - b.min) / (b.max - b.min || 1);
        const y = pad.top + plotH - Math.max(0, Math.min(1, norm)) * plotH;
        pts.push({ x, y, i });
      }

      if (!pts.length) continue;

      // Area gradient fill for first two series
      if (pts.length > 1 && activeSeries.indexOf(s) < 2) {
        const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
        grad.addColorStop(0, `${s.color}38`);
        grad.addColorStop(1, `${s.color}02`);

        ctx.beginPath();
        ctx.moveTo(pts[0].x, pad.top + plotH);
        pts.forEach((p, idx) => {
          if (idx === 0) ctx.lineTo(p.x, p.y);
          else {
            const prev = pts[idx - 1];
            const cx = (prev.x + p.x) / 2;
            ctx.bezierCurveTo(cx, prev.y, cx, p.y, p.x, p.y);
          }
        });
        ctx.lineTo(pts[pts.length - 1].x, pad.top + plotH);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Smooth stroke line
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else {
          const prev = pts[idx - 1];
          const cx = (prev.x + p.x) / 2;
          ctx.bezierCurveTo(cx, prev.y, cx, p.y, p.x, p.y);
        }
      });
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Latest point & hover point dots
      const lastPt = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(lastPt.x, lastPt.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();

      if (this.hoverIndex >= 0) {
        const hPt = pts.find((p) => p.i === this.hoverIndex);
        if (hPt) {
          ctx.beginPath();
          ctx.arc(hPt.x, hPt.y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = s.color;
          ctx.stroke();
        }
      }
    }

    // Hover vertical guide line
    if (this.hoverIndex >= 0 && this.hoverIndex < count) {
      const hx = pad.left + (count === 1 ? plotW / 2 : (this.hoverIndex / (count - 1)) * plotW);
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + plotH);
      ctx.strokeStyle = isLight ? 'rgba(16, 185, 129, 0.5)' : 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }
}

// Radial Ring Gauge for Remaining Shelf-Life (RSL)
function drawShelfLifeRing(canvasId, freshnessPct, status) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const size = 144;
  canvas.width = size * dpr;
  canvas.height = size * dpr;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const r = 58;

  // Background track
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(120, 145, 135, 0.2)';
  ctx.lineWidth = 11;
  ctx.stroke();

  // Foreground progress arc
  const pct = Math.max(0, Math.min(100, Number(freshnessPct) || 0)) / 100;
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + pct * Math.PI * 2;

  let color = '#10b981';
  if (status === 'CRITICAL' || freshnessPct < 40) color = '#ef4444';
  else if (status === 'WARNING' || freshnessPct < 70) color = '#f59e0b';

  ctx.beginPath();
  ctx.arc(cx, cy, r, startAngle, endAngle);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = 11;
  ctx.stroke();

  ctx.restore();
}

window.TelemetryChartEngine = TelemetryChartEngine;
window.drawShelfLifeRing = drawShelfLifeRing;
