/*
 * Pantry Inventory Tracker: small helpers for building the page.
 *
 * Everything is made with createElement and textContent, never innerHTML, so
 * text from a form, a CSV or a backup can't turn into markup.
 */
(function (root) {
  "use strict";
  const here = document.currentScript.src;
  const $ = (sel, from) => (from || document).querySelector(sel);

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else if (k === "value") node.value = v;
        else node.setAttribute(k, v === true ? "" : v);
      }
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  /** Replace a node's contents, skipping null and false. */
  function fill(node, ...children) {
    node.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svg(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    for (const c of children) if (c != null) node.append(c);
    return node;
  }
  /** An icon from the sprite in index.html. Always decorative; the text beside it carries the meaning. */
  const icon = (name) => svg("svg", { class: "icon", "aria-hidden": "true", focusable: "false" }, svg("use", { href: `#i-${name}` }));

  const fmtNum = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const plural = (n, one, many) => `${fmtNum(n)} ${n === 1 ? one : many || one + "s"}`;
  /** An amount of an item, in its own unit: "1 can", "12 cans". */
  const amount = (n, unit) => `${fmtNum(n)} ${root.PantryLogic.unitFor(n, unit)}`;
  /** "Jan 7, 2027" from "2027-01-07". */
  function fmtDate(dateStr) {
    const d = root.PantryLogic.parseDate(dateStr);
    return d ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  }

  /** Minus, a number box and plus. `get` returns the text to show, `set` takes what was typed. */
  function stepper({ label, get, set, step, max, placeholder }) {
    const input = el("input", {
      type: "number",
      min: "0",
      max: max == null ? null : String(max),
      step: "any",
      inputmode: "decimal",
      "aria-label": `${label}, quantity`,
      placeholder: placeholder ?? "0",
      onfocus: (e) => e.target.select(),
      oninput: (e) => set(e.target.value),
    });
    const less = el("button", { type: "button", "aria-label": `One fewer ${label}`, onclick: () => step(-1) }, icon("minus"));
    const more = el("button", { type: "button", "aria-label": `One more ${label}`, onclick: () => step(1) }, icon("plus"));
    return {
      node: el("div", { class: "stepper" }, less, input, more),
      input,
      refresh() {
        const v = get();
        if (document.activeElement !== input && input.value !== v) input.value = v;
        less.disabled = Number(v === "" ? placeholder || 0 : v) <= 0;
        more.disabled = max != null && Number(v) >= max;
      },
    };
  }

  function flash(node, text, tone) {
    node.textContent = text;
    node.dataset.tone = tone || "ok";
  }

  /** Say something to screen readers without showing it. */
  function announce(text) {
    const live = $("#sr-status");
    live.textContent = "";
    setTimeout(() => (live.textContent = text), 50);
  }

  function showBanner(text, tone) {
    const b = $("#banner");
    b.replaceChildren(el("span", { text }), el("button", { type: "button", class: "link", text: "Dismiss", onclick: () => (b.hidden = true) }));
    b.dataset.tone = tone || "info";
    b.hidden = false;
  }

  let toastTimer = 0;
  let toastAt = 0;
  /** Clear a message once someone has moved on, so it doesn't cover what they're doing next. */
  function clearToast() {
    if (Date.now() - toastAt < 600) return; // the page itself moving on, right after a save
    clearTimeout(toastTimer);
    $("#toast").hidden = true;
  }
  /**
   * A short message at the bottom of the screen, with an optional Undo button.
   * It waits while it is being pointed at or focused, so it can't vanish mid-reach.
   */
  function toast(text, options) {
    const { undo, tone } = options || {};
    const box = $("#toast");
    clearTimeout(toastTimer);
    const hide = () => {
      clearTimeout(toastTimer);
      box.hidden = true;
    };
    const wait = () => {
      clearTimeout(toastTimer);
      toastTimer = setTimeout(hide, undo ? 9000 : 5000);
    };
    fill(
      box,
      el("span", { text }),
      undo && el("button", { type: "button", id: "toast-undo", text: "Undo", onclick: () => (hide(), undo()) }),
      el("button", { type: "button", class: "toast-close", "aria-label": "Dismiss message", onclick: hide }, icon("close"))
    );
    box.dataset.tone = tone || "ok";
    box.hidden = false;
    // Nothing outside an open window can be pressed or is read out, so the message goes inside it.
    const inside = [...document.querySelectorAll("dialog[open]")].at(-1) || document.body;
    if (box.parentNode !== inside) inside.append(box);
    toastAt = Date.now();
    box.onpointerenter = box.onfocusin = () => clearTimeout(toastTimer);
    box.onpointerleave = box.onfocusout = wait;
    wait();
  }

  /** Two-press confirm without a blocking dialog, for things Undo can't cover. True on the second press. */
  function armed(btn, confirmText) {
    const show = (text, name) => {
      btn.textContent = text;
      if (name) btn.setAttribute("aria-label", name); // what a screen reader says instead of the words on it
    };
    const reset = () => {
      btn.dataset.armed = "";
      show(btn.dataset.label, btn.dataset.name);
    };
    if (btn.dataset.armed === "1") {
      reset();
      return true;
    }
    const name = btn.getAttribute("aria-label") || "";
    btn.dataset.label = btn.textContent;
    btn.dataset.name = name;
    btn.dataset.armed = "1";
    show(confirmText, name && `${confirmText}: ${name}`);
    announce(`Press again to confirm: ${name || btn.dataset.label}.`);
    setTimeout(() => btn.dataset.armed === "1" && reset(), 6000);
    return false;
  }

  function download(filename, text, type) {
    const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: filename });
    document.body.append(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
  }

  let fields = 0;
  /** A password box that can be shown, because long passwords are hard to type blind. */
  function passwordField(label, isNew) {
    const id = `pw-${++fields}`;
    const input = el("input", { id, name: "password", type: "password", maxlength: "200", autocomplete: isNew ? "new-password" : "current-password", autocapitalize: "none", spellcheck: "false", required: true });
    const show = el("button", {
      type: "button",
      text: "Show",
      "aria-label": "Show password",
      onclick: () => {
        const hidden = input.type === "password";
        input.type = hidden ? "text" : "password";
        show.textContent = hidden ? "Hide" : "Show";
        show.setAttribute("aria-label", hidden ? "Hide password" : "Show password");
      },
    });
    return el("div", { class: "field" }, el("label", { for: id, text: label }), el("div", { class: "withbtn" }, input, show));
  }

  // The only scripts that may be added once the page has opened. Browsers with
  // Trusted Types refuse any other, because of the policy in index.html.
  const LATER = ["vendor/zxing.min.js", "vendor/anthropic-sdk.min.js", "sw.js"].map((f) => new URL(f, here).href);
  const rules = {
    createScriptURL(file) {
      const url = new URL(file, here).href;
      if (LATER.includes(url.split("?")[0])) return url;
      throw new TypeError("not one of this app's files");
    },
  };
  const policy = root.trustedTypes ? root.trustedTypes.createPolicy("pantry-files", rules) : rules;
  const scriptUrl = (file) => policy.createScriptURL(file);
  const loading = {};
  /** Load one of the bigger files when it is first needed, with the same version tag as this one. */
  function loadScript(file) {
    loading[file] ??= new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = scriptUrl(file + new URL(here).search);
      s.onload = () => ok();
      s.onerror = () => {
        delete loading[file];
        s.remove();
        fail(new Error("not loaded"));
      };
      document.head.append(s);
    });
    return loading[file];
  }

  /** Open a <dialog>. The browser keeps focus inside it and gives focus back on close. */
  function openDialog(dlg) {
    if (dlg.open) return;
    dlg.addEventListener("close", () => dlg.contains($("#toast")) && document.body.append($("#toast")), { once: true });
    dlg.showModal();
  }

  root.PantryUI = { $, el, fill, svg, icon, fmtNum, plural, amount, fmtDate, flash, announce, showBanner, toast, clearToast, armed, download, openDialog, passwordField, stepper, scriptUrl, loadScript };
})(window);
