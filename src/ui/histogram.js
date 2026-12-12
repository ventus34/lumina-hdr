import { getReferenceNits } from '../color/luminance.js';
import { LUMA_709 } from '../color/pipeline.js';

const HISTOGRAM_LOG2_RANGE = 5;

function luminanceBin(value, numBins) {
  const half = numBins / 2;
  if (value <= 1) return Math.floor(Math.max(0, value) * (half - 1));
  return half + Math.floor(Math.min(1, Math.log2(value) / HISTOGRAM_LOG2_RANGE) * (half - 1));
}

export function summarizeHistogram(data, numBins, maxSamples) {
  const histR = new Uint32Array(numBins);
  const histG = new Uint32Array(numBins);
  const histB = new Uint32Array(numBins);
  const histLum = new Uint32Array(numBins);
  const pixels = data.length / 4;
  const totalSamples = Math.min(maxSamples, pixels);
  let seed = 0x6a09e667;
  for (let sample = 0; sample < totalSamples; sample++) {
    // Stratified sampling with a fixed seed avoids locking to repeating columns
    // or rows while giving the same image a stable histogram.
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const start = Math.floor(sample * pixels / totalSamples);
    const end = Math.floor((sample + 1) * pixels / totalSamples);
    const i = (start + Math.floor((seed >>> 0) / 4294967296 * (end - start))) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = LUMA_709[0] * r + LUMA_709[1] * g + LUMA_709[2] * b;
    histR[luminanceBin(r, numBins)]++;
    histG[luminanceBin(g, numBins)]++;
    histB[luminanceBin(b, numBins)]++;
    histLum[luminanceBin(lum, numBins)]++;
  }
  const maxBinVal = Math.max(1, ...histR, ...histG, ...histB, ...histLum);
  return { imageData: data, numBins, histR, histG, histB, histLum, maxBinVal, totalSamples };
}

export function initHistogram(state) {
  const get = (id) => document.getElementById(id);
  const el = {
    histogramOverlay: get('histogram-overlay'),
    btnHistogramExpand: get('btn-histogram-expand'),
    histogramControls: get('histogram-controls'),
    histogramTooltip: get('histogram-tooltip'),
    histogramTitle: get('histogram-title'),
    histogramCanvas: get('histogram-canvas')
  };
  const histogramState = { expanded: false, channel: 'all', scale: 'log', hoverX: null, hoverY: null };
  const currentImageReferenceNits = () => getReferenceNits({ ...state.grade, luminanceUnit: state.image?.luminanceUnit });
  let cachedHistogram;
  let frame = 0;

  function requestHistogramDraw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      drawHistogram();
      updateHistogramTooltip();
    });
  }

  // Draw Luminance and Channel Histogram
  function drawHistogram() {
    const currentImage = state.image;
    const canvas = el.histogramCanvas;
    const ctx = canvas.getContext('2d');

    // Set physical display width/height for canvas rendering
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height || !ctx) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.clearRect(0, 0, width, height);

    if (!currentImage?.data) return;

    const numBins = histogramState.expanded ? 256 : 128;
    const maxSamples = histogramState.expanded ? 100000 : 25000;

    if (cachedHistogram?.imageData !== currentImage.data || cachedHistogram.numBins !== numBins) {
      cachedHistogram = summarizeHistogram(currentImage.data, numBins, maxSamples);
    }

    const { histR, histG, histB, histLum, maxBinVal } = cachedHistogram;

    // Account for tick labels space at the bottom if expanded
    const axisHeight = histogramState.expanded ? 20 : 0;
    const drawHeight = height - axisHeight;

    // Logarithmic height scale vs linear height scale
    const scaleHeight = (val) => {
      if (val === 0) return 0;
      if (histogramState.scale === 'log') {
        const factor = Math.log1p(val) / Math.log1p(maxBinVal);
        return Math.max(0, factor * (drawHeight - 10));
      } else {
        const factor = val / maxBinVal;
        return Math.max(0, factor * (drawHeight - 10));
      }
    };

    const drawPath = (histogram, color, fillStyle) => {
      ctx.beginPath();
      ctx.moveTo(0, drawHeight);

      for (let i = 0; i < numBins; i++) {
        const x = (i / (numBins - 1)) * width;
        const h = scaleHeight(histogram[i]);
        const y = drawHeight - h;
        ctx.lineTo(x, y);
      }

      ctx.lineTo(width, drawHeight);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    };

    // Draw filtered paths
    const ch = histogramState.channel;
    if (ch === 'all') {
      drawPath(histR, 'rgba(239, 68, 68, 0.75)', 'rgba(239, 68, 68, 0.04)');
      drawPath(histG, 'rgba(16, 185, 129, 0.75)', 'rgba(16, 185, 129, 0.04)');
      drawPath(histB, 'rgba(59, 130, 246, 0.75)', 'rgba(59, 130, 246, 0.04)');
      drawPath(histLum, 'rgba(241, 245, 249, 0.85)', 'rgba(241, 245, 249, 0.02)');
    } else if (ch === 'r') {
      drawPath(histR, 'rgba(239, 68, 68, 0.95)', 'rgba(239, 68, 68, 0.08)');
    } else if (ch === 'g') {
      drawPath(histG, 'rgba(16, 185, 129, 0.95)', 'rgba(16, 185, 129, 0.08)');
    } else if (ch === 'b') {
      drawPath(histB, 'rgba(59, 130, 246, 0.95)', 'rgba(59, 130, 246, 0.08)');
    } else if (ch === 'lum') {
      drawPath(histLum, 'rgba(241, 245, 249, 0.95)', 'rgba(241, 245, 249, 0.08)');
    }

    // The histogram midpoint is the image's linear value of 1.0.
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2, drawHeight);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.stroke();
    ctx.setLineDash([]); // clear dash

    const referenceNits = currentImageReferenceNits();
    const maxNits = referenceNits * (2 ** HISTOGRAM_LOG2_RANGE);
    if (histogramState.expanded) {
      // Horizontal axis line
      ctx.beginPath();
      ctx.moveTo(0, drawHeight);
      ctx.lineTo(width, drawHeight);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
      ctx.stroke();

      const getXForNits = (nitVal) => {
        const pixelVal = nitVal / referenceNits;
        const distance = pixelVal <= 1 ? pixelVal : 1 + Math.log2(pixelVal) / HISTOGRAM_LOG2_RANGE;
        return distance * (width / 2);
      };

      const referenceLabel = currentImage.luminanceUnit === 'scRGB-80-nit' ? 'scRGB' : 'SDR Ref';
      const midpointLabel = `${referenceLabel} (${Math.round(referenceNits)} n)`;
      const ticks = new Map([
        [0, '0'],
        [100, '100 n'],
        [500, '500 n'],
        [1000, '1000 n'],
        [2000, '2000 n'],
        [4000, '4000 n']
      ]);
      ticks.set(referenceNits, midpointLabel);

      ctx.font = '500 8px Outfit';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.textAlign = 'center';

      const midpointLabelWidth = ctx.measureText(midpointLabel).width;
      ticks.forEach((label, nitVal) => {
        if (nitVal > maxNits) return;
        const x = getXForNits(nitVal);
        ctx.beginPath();
        ctx.moveTo(x, drawHeight);
        ctx.lineTo(x, drawHeight + 4);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.stroke();

        const labelGap = (midpointLabelWidth + ctx.measureText(label).width) / 2 + 4;
        if (nitVal !== referenceNits && Math.abs(x - width / 2) < labelGap) return;
        if (nitVal === 0) {
          ctx.textAlign = 'left';
          ctx.fillText(label, x + 2, drawHeight + 11);
        } else if (x > width - 20) {
          ctx.textAlign = 'right';
          ctx.fillText(label, x - 2, drawHeight + 11);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(label, x, drawHeight + 11);
        }
      });
    } else {
      // Basic labels when collapsed
      ctx.font = '700 8px Outfit';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.fillText('SDR', 6, 12);
      ctx.fillText(`HDR (up to ${Math.round(maxNits)} nits)`, width / 2 + 8, 12);
    }

    // Draw Vertical Hairline and Intersection Circles on hover
    if (histogramState.hoverX !== null && histogramState.hoverX >= 0 && histogramState.hoverX <= width && histogramState.hoverY <= drawHeight) {
      const hx = histogramState.hoverX;

      // Draw hairline
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, drawHeight);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      const ratio = hx / width;
      const binIdx = Math.max(0, Math.min(numBins - 1, Math.floor(ratio * numBins)));

      const drawDot = (histogram, dotColor) => {
        const h = scaleHeight(histogram[binIdx]);
        const y = drawHeight - h;
        ctx.beginPath();
        ctx.arc(hx, y, 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.0;
        ctx.stroke();
      };

      if (ch === 'all') {
        drawDot(histR, '#ef4444');
        drawDot(histG, '#10b981');
        drawDot(histB, '#3b82f6');
        drawDot(histLum, '#f1f5f9');
      } else if (ch === 'r') {
        drawDot(histR, '#ef4444');
      } else if (ch === 'g') {
        drawDot(histG, '#10b981');
      } else if (ch === 'b') {
        drawDot(histB, '#3b82f6');
      } else if (ch === 'lum') {
        drawDot(histLum, '#f1f5f9');
      }
    }
  }

  // Map bin index back to relative luminance [0..32]
  function mapBinToLuminance(binIdx, numBins) {
    const halfBins = numBins / 2;
    if (binIdx < halfBins) {
      return binIdx / (halfBins - 1);
    } else {
      const normLog = (binIdx - halfBins) / (halfBins - 1);
      return Math.pow(2.0, normLog * HISTOGRAM_LOG2_RANGE);
    }
  }

  // Update floating hover tooltip content and position
  function updateHistogramTooltip() {
    const currentImage = state.image;
    if (!currentImage?.data || !cachedHistogram || histogramState.hoverX === null) {
      el.histogramTooltip.style.display = 'none';
      return;
    }

    const rect = el.histogramCanvas.getBoundingClientRect();
    if (!rect.width) {
      el.histogramTooltip.style.display = 'none';
      return;
    }
    const ratio = Math.max(0.0, Math.min(1.0, histogramState.hoverX / rect.width));
    const numBins = cachedHistogram.numBins;
    const binIdx = Math.max(0, Math.min(numBins - 1, Math.floor(ratio * numBins)));

    const lum = mapBinToLuminance(binIdx, numBins);
    const nitVal = lum * currentImageReferenceNits();
    const totalSamples = cachedHistogram.totalSamples;

    const pctLum = ((cachedHistogram.histLum[binIdx] / totalSamples) * 100).toFixed(2);
    const pctR = ((cachedHistogram.histR[binIdx] / totalSamples) * 100).toFixed(2);
    const pctG = ((cachedHistogram.histG[binIdx] / totalSamples) * 100).toFixed(2);
    const pctB = ((cachedHistogram.histB[binIdx] / totalSamples) * 100).toFixed(2);

    const isHdrSide = lum > 1.0;
    const zoneLabel = isHdrSide ? 'HDR (Extended)' : 'SDR (Standard)';

    const html = `
      <div class="tooltip-title">${zoneLabel}</div>
      <div class="tooltip-row">
        <span class="tooltip-label">Luminance:</span>
        <span class="tooltip-value" style="color: var(--accent-cyan); font-weight: 600;">${binIdx === numBins - 1 ? '≥ ' : ''}${nitVal.toFixed(1)} nit</span>
      </div>
      <div class="tooltip-row">
        <span class="tooltip-label">Raw Float:</span>
        <span class="tooltip-value">${lum.toFixed(3)}</span>
      </div>
      <div class="tooltip-row" style="margin-top: 4px; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 4px;">
        <span class="tooltip-label" style="color: var(--text-primary);">Lum Count:</span>
        <span class="tooltip-value" style="color: var(--text-primary);">${pctLum}%</span>
      </div>
      <div class="tooltip-row" style="color: #fca5a5;">
        <span class="tooltip-label">Red Count:</span>
        <span class="tooltip-value">${pctR}%</span>
      </div>
      <div class="tooltip-row" style="color: #6ee7b7;">
        <span class="tooltip-label">Green Count:</span>
        <span class="tooltip-value">${pctG}%</span>
      </div>
      <div class="tooltip-row" style="color: #93c5fd;">
        <span class="tooltip-label">Blue Count:</span>
        <span class="tooltip-value">${pctB}%</span>
      </div>
    `;

    el.histogramTooltip.innerHTML = html;

    let tooltipX = histogramState.hoverX + 12;
    let tooltipY = histogramState.hoverY + 12;

    // Approximate sizes for clean layout boundaries
    const tooltipWidth = 175;
    const tooltipHeight = 135;

    if (tooltipX + tooltipWidth > rect.width) {
      tooltipX = histogramState.hoverX - tooltipWidth - 12;
    }
    if (tooltipY + tooltipHeight > rect.height) {
      tooltipY = histogramState.hoverY - tooltipHeight - 12;
    }

    el.histogramTooltip.style.left = `${Math.max(0, tooltipX)}px`;
    el.histogramTooltip.style.top = `${Math.max(0, tooltipY)}px`;
    el.histogramTooltip.style.display = 'flex';
  }

  // Histogram Expand, Control pills, Event Isolation & Cursor tracking
  el.btnHistogramExpand.addEventListener('click', () => {
    histogramState.expanded = !histogramState.expanded;
    if (histogramState.expanded) {
      el.histogramOverlay.classList.add('expanded');
      el.histogramControls.style.display = 'flex';
      el.histogramTitle.textContent = 'Image Histogram Analysis';
      el.btnHistogramExpand.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/>
        </svg>
      `;
    } else {
      el.histogramOverlay.classList.remove('expanded');
      el.histogramControls.style.display = 'none';
      el.histogramTitle.textContent = 'Luminance Histogram';
      el.histogramTooltip.style.display = 'none';
      histogramState.hoverX = null;
      histogramState.hoverY = null;
      el.btnHistogramExpand.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>
        </svg>
      `;
    }
    requestHistogramDraw();
  });
  el.histogramOverlay.addEventListener('transitionend', (e) => {
    if (e.target === el.histogramOverlay && (e.propertyName === 'width' || e.propertyName === 'height')) {
      requestHistogramDraw();
    }
  });

  el.histogramOverlay.querySelectorAll('[data-channel]').forEach(pill => {
    pill.addEventListener('click', () => {
      el.histogramOverlay.querySelectorAll('[data-channel]').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      histogramState.channel = pill.getAttribute('data-channel');
      requestHistogramDraw();
    });
  });

  el.histogramOverlay.querySelectorAll('[data-scale]').forEach(pill => {
    pill.addEventListener('click', () => {
      el.histogramOverlay.querySelectorAll('[data-scale]').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      histogramState.scale = pill.getAttribute('data-scale');
      requestHistogramDraw();
    });
  });

  // Stop canvas panning and zooming interactions when clicking/scrolling the histogram overlay
  const stopPropEvents = ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'click', 'dblclick'];
  stopPropEvents.forEach(evtName => {
    el.histogramOverlay.addEventListener(evtName, (e) => {
      e.stopPropagation();
    });
  });

  el.histogramCanvas.addEventListener('pointermove', (e) => {
    const rect = el.histogramCanvas.getBoundingClientRect();
    histogramState.hoverX = e.clientX - rect.left;
    histogramState.hoverY = e.clientY - rect.top;
    requestHistogramDraw();
  });

  el.histogramCanvas.addEventListener('pointerleave', () => {
    histogramState.hoverX = null;
    histogramState.hoverY = null;
    el.histogramTooltip.style.display = 'none';
    requestHistogramDraw();
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && histogramState.expanded && get('view-viewer').classList.contains('active')) {
      event.preventDefault();
      el.btnHistogramExpand.click();
    }
  });
  const resize = new ResizeObserver(requestHistogramDraw);
  resize.observe(el.histogramCanvas);
  return { draw: requestHistogramDraw };
}
