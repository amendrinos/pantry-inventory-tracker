/*
 * Pantry Inventory Tracker: barcode scanning.
 *
 * Uses the browser's own barcode reader where there is one (Android Chrome) and
 * the bundled ZXing library everywhere else (iPhone, laptops). Frames are read
 * on the device and thrown away: nothing is recorded or sent anywhere.
 */
(function (root) {
  "use strict";
  const { $, el, openDialog } = root.PantryUI;
  const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
  const VERSION = "2.2.0";
  let zxingLoading = null;

  function loadZXing() {
    if (root.ZXing) return Promise.resolve(root.ZXing);
    zxingLoading ??= new Promise((ok, fail) => {
      const s = el("script", { src: `vendor/zxing.min.js?v=${VERSION}` });
      s.onload = () => ok(root.ZXing);
      s.onerror = () => {
        zxingLoading = null;
        s.remove();
        fail(new Error("library"));
      };
      document.head.append(s);
    });
    return zxingLoading;
  }

  /** Returns an async function (video) => barcode text or "". */
  async function makeReader() {
    if ("BarcodeDetector" in root) {
      try {
        const supported = await root.BarcodeDetector.getSupportedFormats();
        const formats = FORMATS.filter((f) => supported.includes(f));
        if (formats.includes("ean_13")) {
          const detector = new root.BarcodeDetector({ formats });
          return async (video) => (await detector.detect(video))[0]?.rawValue || "";
        }
      } catch {
        // fall through to the bundled reader
      }
    }
    const Z = await loadZXing();
    const hints = new Map([
      [Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_E]],
      [Z.DecodeHintType.TRY_HARDER, true],
    ]);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    const canvas = document.createElement("canvas");
    const cx = canvas.getContext("2d", { willReadFrequently: true });
    return async (video) => {
      // The middle band of the picture, where the guide line is.
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw) return "";
      const sh = Math.round(vh * 0.6);
      const scale = Math.min(1, 900 / vw);
      canvas.width = Math.round(vw * scale);
      canvas.height = Math.round(sh * scale);
      cx.drawImage(video, 0, (vh - sh) / 2, vw, sh, 0, 0, canvas.width, canvas.height);
      try {
        const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
        return reader.decodeWithState(bitmap).getText();
      } catch {
        return ""; // no barcode in this frame
      }
    };
  }

  function cameraProblem(e) {
    if (e && e.message === "library") return "The barcode reader didn't load. Check the connection once, then try again. You can type the number below.";
    if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) {
      return "The camera is blocked for this site. Allow it in your browser's settings, or type the number below.";
    }
    if (e && (e.name === "NotFoundError" || e.name === "OverconstrainedError")) return "No camera was found. Type the number under the barcode below.";
    return "The camera couldn't start. Close other apps that use it, or type the number below.";
  }

  let session = null;

  /**
   * Open the scanner. With `code` (from a USB scanner) the camera stays off.
   * `onCode(code, api)` runs for each new barcode.
   * api: say(text, tone), pause(), resume(), slot (a place for buttons), close().
   */
  async function open({ title, code, onCode }) {
    const dlg = $("#scan-dialog");
    const video = $("#scan-video");
    const status = $("#scan-status");
    const slot = $("#scan-slot");
    const manual = $("#scan-manual");
    const me = { live: true, paused: false, stream: null, last: "", lastAt: 0 };
    session = me;
    $("#scan-title").textContent = title || "Scan a barcode";
    slot.replaceChildren();
    manual.value = "";
    const say = (text, tone) => {
      status.textContent = text;
      status.dataset.tone = tone || "";
    };
    const api = {
      say,
      slot,
      pause: () => {
        me.paused = true;
        dlg.dataset.paused = "1";
      },
      resume: () => {
        me.paused = false;
        delete dlg.dataset.paused;
        slot.replaceChildren();
        // The same package is usually still in view: don't count it again until it's been taken away.
        me.lastAt = Date.now();
      },
      close: () => dlg.close(),
    };
    const stop = () => {
      me.live = false;
      me.stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      if (session === me) session = null;
    };
    dlg.addEventListener("close", stop, { once: true });
    const got = (raw) => {
      const found = root.PantryLogic.cleanBarcode(raw);
      if (!found) return false;
      navigator.vibrate?.(40);
      onCode(found, api);
      return true;
    };
    $("#scan-manual-form").onsubmit = (e) => {
      e.preventDefault();
      if (got(manual.value)) manual.value = "";
      else say("Type the digits printed under the barcode.", "error");
    };
    delete dlg.dataset.paused;
    say(code ? "" : "Starting the camera…");
    dlg.toggleAttribute("data-nocamera", !!code);
    openDialog(dlg);
    if (code) return void onCode(code, api);

    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("none"), { name: "NotFoundError" });
      const [read, stream] = await Promise.all([
        makeReader(),
        navigator.mediaDevices
          .getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } })
          .then((s) => {
            // The dialog may have been closed while the permission prompt was up.
            if (!me.live) s.getTracks().forEach((t) => t.stop());
            return (me.stream = s);
          }),
      ]);
      if (!me.live) return;
      video.srcObject = stream;
      await video.play();
      say("Hold the barcode steady across the line.");
      const tick = async () => {
        if (!me.live) return;
        if (!me.paused) {
          const text = await read(video).catch(() => "");
          const at = Date.now();
          // A package held in view counts once. Take it away and bring it back to count another.
          if (me.live && !me.paused && text) {
            const again = text === me.last && at - me.lastAt < 1800;
            me.last = text;
            me.lastAt = at;
            if (!again) got(text);
          }
        }
        setTimeout(tick, 140);
      };
      tick();
    } catch (e) {
      if (!me.live) return;
      me.stream?.getTracks().forEach((t) => t.stop());
      say(cameraProblem(e), "error");
      manual.focus();
    }
  }

  root.PantryScan = {
    loadZXing,
    open,
  };
})(window);
