(function (root) {
  'use strict';
  function createDetector() {
    let first = null;
    let last = null;
    let heard = false;
    return {
      sample(db, now, threshold, silenceMs) {
        const aboveThreshold = db >= threshold;
        if (aboveThreshold) {
          first ??= now;
          if (now - first >= 180) heard = true;
          if (heard) last = now;
        } else {
          first = null;
        }
        const remaining = heard ? Math.max(0, silenceMs - (now - last)) : null;
        return { heard, speaking: heard && aboveThreshold, remaining, done: remaining === 0 };
      }
    };
  }

  const api = { createDetector };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LittleLampCore = api;
})(globalThis);
