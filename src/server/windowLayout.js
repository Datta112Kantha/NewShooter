'use strict';

const DEFAULT_STAGGER_STEP_X = 36;
const DEFAULT_STAGGER_STEP_Y = 36;
const MIN_STAGGER_WIDTH = 500;
const MIN_STAGGER_HEIGHT = 400;
const MIN_MENU_BAR_TOP = 48;

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Computes deterministic non-overlapping staggered window bounds within screen bounds,
 * respecting multi-monitor origin offsets and a minimum OS menu-bar top margin.
 */
function computeStaggerWindowBounds({
  slotIndex = 0,
  anchorLeft,
  anchorTop,
  availLeft = 0,
  availTop = 0,
  screenWidth = 1440,
  screenHeight = 900,
  hVal,
  vVal,
  hGap = 20,
  vGap = 20,
  windowWidth,
  windowHeight,
  stepX = DEFAULT_STAGGER_STEP_X,
  stepY = DEFAULT_STAGGER_STEP_Y,
  baseX = 36,
  baseY = 50
} = {}) {
  const originLeft = toFiniteNumber(availLeft) ?? 0;
  const originTop = toFiniteNumber(availTop) ?? 0;

  const availW = Math.max(640, Number(screenWidth || 1440));
  const availH = Math.max(520, Number(screenHeight || 900));

  const hRaw = toFiniteNumber(hVal ?? hGap ?? 20) ?? 20;
  const vRaw = toFiniteNumber(vVal ?? vGap ?? 20) ?? 20;
  const hPercent = Math.max(10, Math.min(100, hRaw));
  const vPercent = Math.max(10, Math.min(100, vRaw));

  const explicitW = toFiniteNumber(windowWidth);
  const explicitH = toFiniteNumber(windowHeight);
  const rawW = explicitW !== null ? Math.round(explicitW) : Math.round(availW * (hPercent / 100));
  const rawH = explicitH !== null ? Math.round(explicitH) : Math.round(availH * (vPercent / 100));

  const w = Math.max(MIN_STAGGER_WIDTH, Math.min(availW, rawW));
  const h = Math.max(MIN_STAGGER_HEIGHT, Math.min(availH, rawH));

  const dx = Math.max(1, Math.round(Number(stepX || DEFAULT_STAGGER_STEP_X)));
  const dy = Math.max(1, Math.round(Number(stepY || DEFAULT_STAGGER_STEP_Y)));

  const minLeft = originLeft + Math.max(0, Math.round(Number(baseX ?? 36)));
  const minTop = Math.max(originTop + MIN_MENU_BAR_TOP, originTop + Math.round(Number(baseY ?? 50)));
  const maxLeft = Math.max(minLeft, originLeft + availW - w);
  const maxTop = Math.max(minTop, originTop + availH - h);

  const slot = Math.max(0, Math.floor(Number(slotIndex || 0)));
  const anchorL = toFiniteNumber(anchorLeft);
  const anchorT = toFiniteNumber(anchorTop);
  const hasAnchor = anchorL !== null && anchorT !== null;

  const stepsPerCol = Math.max(1, Math.floor((maxTop - minTop) / dy) + 1);
  const colShift = Math.max(dx * 3, Math.round(w * 0.35));
  const spanX = Math.max(1, maxLeft - minLeft + 1);

  if (hasAnchor) {
    const startL = Math.max(minLeft, Math.min(maxLeft, Math.round(anchorL)));
    const startT = Math.max(minTop, Math.min(maxTop, Math.round(anchorT)));
    const nextL = startL + (slot + 1) * dx;
    const nextT = startT + (slot + 1) * dy;

    if (nextL <= maxLeft && nextT <= maxTop) {
      return { left: nextL, top: nextT, width: w, height: h };
    }

    const approxAnchorSteps = Math.max(0, Math.round((startT - minTop) / dy));
    const totalSlot = approxAnchorSteps + slot + 1;
    const colIdx = Math.floor(totalSlot / stepsPerCol);
    const rowIdx = totalSlot % stepsPerCol;
    const wrappedLeft = minLeft + ((colIdx * colShift + rowIdx * dx) % spanX);
    const wrappedTop = Math.min(maxTop, minTop + rowIdx * dy);
    return {
      left: Math.round(wrappedLeft),
      top: Math.round(wrappedTop),
      width: w,
      height: h
    };
  }

  const rawLeft = minLeft + slot * dx;
  const rawTop = minTop + slot * dy;
  if (rawLeft <= maxLeft && rawTop <= maxTop) {
    return { left: rawLeft, top: rawTop, width: w, height: h };
  }

  const colIdx = Math.floor(slot / stepsPerCol);
  const rowIdx = slot % stepsPerCol;
  const wrappedLeft = minLeft + ((colIdx * colShift + rowIdx * dx) % spanX);
  const wrappedTop = Math.min(maxTop, minTop + rowIdx * dy);
  return {
    left: Math.round(wrappedLeft),
    top: Math.round(wrappedTop),
    width: w,
    height: h
  };
}

module.exports = {
  computeStaggerWindowBounds,
  DEFAULT_STAGGER_STEP_X,
  DEFAULT_STAGGER_STEP_Y,
  MIN_STAGGER_WIDTH,
  MIN_STAGGER_HEIGHT,
  MIN_MENU_BAR_TOP
};
