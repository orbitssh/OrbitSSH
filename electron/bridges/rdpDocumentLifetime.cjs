"use strict";

// A reload keeps the WebContents id. Invalidate the old document before any
// asynchronous cleanup, so late dialog/open results cannot recreate its state.
function createRdpDocumentTracker(cleanup) {
  const owners = new WeakMap();
  return function track(sender) {
    if (!Number.isSafeInteger(sender?.id) || !sender.once) return () => true;
    if (!owners.has(sender)) {
      const id = sender.id;
      owners.set(sender, 0);
      const invalidate = () => {
        owners.set(sender, owners.get(sender) + 1);
        cleanup(id);
      };
      const navigate = (details, _url, inPlace, mainFrame) => {
        if ((details?.isMainFrame ?? mainFrame) && !(details?.isSameDocument ?? inPlace)) {
          invalidate();
        }
      };
      sender.on?.("did-start-navigation", navigate);
      sender.on?.("render-process-gone", invalidate);
      sender.once("destroyed", () => {
        sender.removeListener?.("did-start-navigation", navigate);
        sender.removeListener?.("render-process-gone", invalidate);
        invalidate();
      });
    }
    const generation = owners.get(sender);
    return () => !sender.isDestroyed?.() && owners.get(sender) === generation;
  };
}

module.exports = { createRdpDocumentTracker };
