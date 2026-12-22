(function (g) {
  'use strict';

  // Default local controller endpoints for unpacked development.
  // When downloaded from a hosted controller (e.g. Render), extensionPacker.js
  // dynamically replaces this file inside the ZIP with the server's live URLs.
  g.BIN4RY_SERVER_CONFIG = {
    wsUrl: 'ws://127.0.0.1:8080',
    httpUrl: 'http://127.0.0.1:8080',
    baked: false
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
