(function (root) {
  'use strict';

  // Original extension parity (relay-extension-original/script/manage.js):
  // - Fixed compact 500x400 window size (0.7 zoom)
  // - H / V sliders represent pixel cascade gaps (10px..100px, default 10px)
  // - Step per window: dx = 5 + hGap (15px default), dy = 10 + vGap (20px default)
  // - Anchors directly from user's window { left, top } without clamping up to (36, 50)
  const DEFAULT_H_GAP = 10;
  const DEFAULT_V_GAP = 10;
  const DEFAULT_STAGGER_STEP_X = 5 + DEFAULT_H_GAP; // 15px
  const DEFAULT_STAGGER_STEP_Y = 10 + DEFAULT_V_GAP; // 20px
  const DEFAULT_WINDOW_WIDTH = 500;
  const DEFAULT_WINDOW_HEIGHT = 400;
  const MIN_STAGGER_WIDTH = 500;
  const MIN_STAGGER_HEIGHT = 400;
  const MIN_MENU_BAR_TOP = 48;

  function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return NaN;
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }

  function computeStaggerWindowBounds({
    slotIndex = 0,
    anchorLeft,
    anchorTop,
    includeAnchorAtSlotZero = false,
    availLeft = 0,
    availTop = 0,
    screenWidth = 1440,
    screenHeight = 900,
    hVal,
    vVal,
    hGap,
    vGap,
    windowWidth,
    windowHeight,
    stepX,
    stepY,
    baseX = 36,
    baseY = 48
  } = {}) {
    const originLeftNum = toFiniteNumber(availLeft);
    const originTopNum = toFiniteNumber(availTop);
    const originLeft = Number.isFinite(originLeftNum) ? originLeftNum : 0;
    const originTop = Number.isFinite(originTopNum) ? originTopNum : 0;

    const swNum = toFiniteNumber(screenWidth);
    const shNum = toFiniteNumber(screenHeight);
    const availW = Math.max(500, Number.isFinite(swNum) && swNum > 0 ? swNum : 1440);
    const availH = Math.max(400, Number.isFinite(shNum) && shNum > 0 ? shNum : 900);

    const hRaw = toFiniteNumber(hVal ?? hGap);
    const vRaw = toFiniteNumber(vVal ?? vGap);
    const hPx = Math.max(0, Math.min(200, Number.isFinite(hRaw) ? hRaw : DEFAULT_H_GAP));
    const vPx = Math.max(0, Math.min(200, Number.isFinite(vRaw) ? vRaw : DEFAULT_V_GAP));

    const explicitW = toFiniteNumber(windowWidth);
    const explicitH = toFiniteNumber(windowHeight);
    const w = Number.isFinite(explicitW)
      ? Math.max(MIN_STAGGER_WIDTH, Math.min(availW, Math.round(explicitW)))
      : Math.min(availW, DEFAULT_WINDOW_WIDTH);
    const h = Number.isFinite(explicitH)
      ? Math.max(MIN_STAGGER_HEIGHT, Math.min(availH, Math.round(explicitH)))
      : Math.min(availH, DEFAULT_WINDOW_HEIGHT);

    const dxRaw = toFiniteNumber(stepX);
    const dyRaw = toFiniteNumber(stepY);
    const dx = Math.max(1, Math.round(Number.isFinite(dxRaw) && dxRaw > 0 ? dxRaw : (5 + hPx)));
    const dy = Math.max(1, Math.round(Number.isFinite(dyRaw) && dyRaw > 0 ? dyRaw : (10 + vPx)));

    const maxLeft = Math.max(originLeft, originLeft + availW - w);
    const maxTop = Math.max(originTop, originTop + availH - h);

    const slotRaw = toFiniteNumber(slotIndex);
    const slot = Math.max(0, Math.floor(Number.isFinite(slotRaw) ? slotRaw : 0));

    const anchorLNum = toFiniteNumber(anchorLeft);
    const anchorTNum = toFiniteNumber(anchorTop);
    const hasAnchor = Number.isFinite(anchorLNum) && Number.isFinite(anchorTNum);

    const colShift = Math.max(dx * 4, Math.round(w * 0.25));
    const spanX = Math.max(1, maxLeft - originLeft + 1);

    if (hasAnchor) {
      // Honor user's exact anchor position within the monitor's usable work area
      // (no forced jump up to minLeft=36 / minTop=50).
      const startL = Math.max(originLeft, Math.min(maxLeft, Math.round(anchorLNum)));
      const startT = Math.max(originTop, Math.min(maxTop, Math.round(anchorTNum)));
      const stepNum = includeAnchorAtSlotZero ? slot : (slot + 1);
      const nextL = startL + stepNum * dx;
      const nextT = startT + stepNum * dy;

      if (nextL <= maxLeft && nextT <= maxTop) {
        return { left: nextL, top: nextT, width: w, height: h };
      }

      // Smooth anchor-relative column wrap: shift right relative to startL instead of
      // teleporting back to the left edge of the monitor.
      const colTopOrigin = (maxTop - startT) >= dy * 2 ? startT : originTop;
      const stepsPerCol = Math.max(1, Math.floor((maxTop - colTopOrigin) / dy) + 1);
      const colIdx = Math.floor(stepNum / stepsPerCol);
      const rowIdx = stepNum % stepsPerCol;
      const rawWrapL = startL + colIdx * colShift + rowIdx * dx;
      const wrappedLeft = rawWrapL <= maxLeft
        ? rawWrapL
        : originLeft + (((rawWrapL - originLeft) % spanX) + spanX) % spanX;
      const wrappedTop = Math.min(maxTop, colTopOrigin + rowIdx * dy);
      return { left: Math.round(wrappedLeft), top: Math.round(wrappedTop), width: w, height: h };
    }

    // No existing anchor: start cleanly below the OS menu bar
    const bxRaw = toFiniteNumber(baseX);
    const byRaw = toFiniteNumber(baseY);
    const minLeft = originLeft + Math.max(0, Math.round(Number.isFinite(bxRaw) ? bxRaw : 36));
    const minTop = Math.max(originTop + MIN_MENU_BAR_TOP, originTop + Math.round(Number.isFinite(byRaw) ? byRaw : 48));
    const unanchoredMaxLeft = Math.max(minLeft, maxLeft);
    const unanchoredMaxTop = Math.max(minTop, maxTop);

    const rawLeft = minLeft + slot * dx;
    const rawTop = minTop + slot * dy;
    if (rawLeft <= unanchoredMaxLeft && rawTop <= unanchoredMaxTop) {
      return { left: rawLeft, top: rawTop, width: w, height: h };
    }

    const stepsPerCol = Math.max(1, Math.floor((unanchoredMaxTop - minTop) / dy) + 1);
    const colIdx = Math.floor(slot / stepsPerCol);
    const rowIdx = slot % stepsPerCol;
    const unanchoredSpanX = Math.max(1, unanchoredMaxLeft - minLeft + 1);
    const wrappedLeft = minLeft + ((colIdx * colShift + rowIdx * dx) % unanchoredSpanX);
    const wrappedTop = Math.min(unanchoredMaxTop, minTop + rowIdx * dy);
    return { left: Math.round(wrappedLeft), top: Math.round(wrappedTop), width: w, height: h };
  }

  const api = {
    DEFAULT_H_GAP,
    DEFAULT_V_GAP,
    DEFAULT_STAGGER_STEP_X,
    DEFAULT_STAGGER_STEP_Y,
    DEFAULT_WINDOW_WIDTH,
    DEFAULT_WINDOW_HEIGHT,
    MIN_STAGGER_WIDTH,
    MIN_STAGGER_HEIGHT,
    MIN_MENU_BAR_TOP,
    computeStaggerWindowBounds
  };

  root.WindowLayout = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
