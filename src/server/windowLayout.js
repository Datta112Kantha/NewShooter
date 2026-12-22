'use strict';

// Share exact window layout math with extension/lib/window-layout.js for 100% parity
const extLayout = require('../../extension/lib/window-layout');

module.exports = {
  computeStaggerWindowBounds: extLayout.computeStaggerWindowBounds,
  DEFAULT_H_GAP: extLayout.DEFAULT_H_GAP,
  DEFAULT_V_GAP: extLayout.DEFAULT_V_GAP,
  DEFAULT_STAGGER_STEP_X: extLayout.DEFAULT_STAGGER_STEP_X,
  DEFAULT_STAGGER_STEP_Y: extLayout.DEFAULT_STAGGER_STEP_Y,
  DEFAULT_WINDOW_WIDTH: extLayout.DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT: extLayout.DEFAULT_WINDOW_HEIGHT,
  MIN_STAGGER_WIDTH: extLayout.MIN_STAGGER_WIDTH,
  MIN_STAGGER_HEIGHT: extLayout.MIN_STAGGER_HEIGHT,
  MIN_MENU_BAR_TOP: extLayout.MIN_MENU_BAR_TOP
};
