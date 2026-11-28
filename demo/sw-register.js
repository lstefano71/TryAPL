// Ensures the page is cross-origin isolated before the interpreter starts.
// When the host does not send COOP/COEP (GitHub Pages), install sw.js and reload once under its control.
(function () {
  if (window.crossOriginIsolated || !window.isSecureContext || !("serviceWorker" in navigator)) return;
  var key = "tryapl-vnext:isolation-reload";
  if (sessionStorage.getItem(key)) {
    sessionStorage.removeItem(key);
    return; // already reloaded once; let the app report the unsupported browser
  }
  window.tryaplIsolationPending = true;
  navigator.serviceWorker.register("sw.js").then(function (registration) {
    function reload() {
      sessionStorage.setItem(key, "1");
      location.reload();
    }
    if (navigator.serviceWorker.controller) return reload();
    var worker = registration.installing || registration.waiting || registration.active;
    if (worker && worker.state === "activated") return reload();
    navigator.serviceWorker.addEventListener("controllerchange", reload);
  }, function (error) {
    window.tryaplIsolationPending = false;
    console.error("Service worker registration failed", error);
  });
})();
