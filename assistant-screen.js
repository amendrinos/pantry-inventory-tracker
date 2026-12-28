/*
 * Pantry Inventory Tracker: the Ask Claude screen, and the two places Claude
 * can help elsewhere (reading a delivery, rewriting a donation letter).
 *
 * The key lives in this file's memory only. It is never saved, synced or put in
 * a backup, and it is gone when the page closes or reloads.
 */
(function (root) {
  "use strict";
  const A = root.PantryAssistant;
  const { $, el, fill, toast, announce } = root.PantryUI;
  // The same version tag as this file, so an update never mixes old and new.
  const here = document.currentScript.src;
  const SDK_FILE = new URL(`vendor/anthropic-sdk.min.js${new URL(here).search}`, here).href;
  const EXAMPLES = ["What should we give out first this week?", "Are we serving more households than last month?", "What can we put in bags for 40 families?", "What should I ask the food bank for, and why?"];
  const MAX_EDGE = 1568; // pixels; bigger photos cost more and read no better

  const money = (c) => (c < 0.01 ? "under 1¢" : `about ${c < 1 ? `${Math.round(c * 100)}¢` : `$${c.toFixed(2)}`}`);

  let loading = null;
  function loadSdk() {
    loading ??= new Promise((ok, fail) => {
      const s = el("script", { src: SDK_FILE });
      s.onload = () => (root.PantryAnthropic ? ok(root.PantryAnthropic) : fail(new Error("not loaded")));
      s.onerror = () => {
        loading = null;
        fail(new A.AssistantError("Couldn't load the assistant. Check the internet connection."));
      };
      document.head.append(s);
    });
    return loading;
  }

  /** A photo small enough to send, as JPEG. */
  async function shrink(file) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new A.AssistantError("That photo couldn't be opened. Try a JPEG or PNG.");
    }
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return { type: "image/jpeg", data: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] };
  }

  /** ctx: { data(), plan(), now(), fillDelivery(lines, dropped), here() }. here() says if this screen is in front. */
  function create(ctx) {
    let sdk = null;
    let client = null;
    let chat = []; // [{ question, answer, steps, cost }]
    let working = null; // AbortController while something is being asked

    function status(id, text, tone) {
      const box = $(id);
      box.textContent = text;
      box.dataset.tone = tone || "";
    }
    /** Run one request at a time. While it runs, its button stops it. */
    async function run(statusId, button, busy, job) {
      if (working) return;
      working = new AbortController();
      const label = button.textContent;
      button.textContent = "Stop";
      button.dataset.stop = "1";
      status(statusId, busy);
      try {
        await job(working.signal);
      } catch (e) {
        status(statusId, A.explain(e, sdk), "error");
      } finally {
        working = null;
        button.textContent = label;
        button.dataset.stop = "";
      }
    }
    const stopOr = (button, start) => (button.dataset.stop ? working?.abort() : start());

    // ---------- the key ----------
    $("#ai-key-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("#ai-key");
      const key = input.value.trim();
      if (!/^sk-ant-[\w-]{10,}$/.test(key)) return status("#ai-key-status", "That doesn't look like a Claude API key. They start with sk-ant-.", "error");
      const button = $("#ai-connect-btn");
      button.disabled = true;
      status("#ai-key-status", "Checking the key…");
      try {
        sdk = await loadSdk();
        // The SDK warns against putting your own key in a page others open. Here each person brings theirs.
        const mine = new sdk.Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 180000 });
        await mine.models.retrieve(A.MODEL); // costs nothing, and says at once if the key is wrong
        client = mine;
        input.value = "";
        status("#ai-key-status", "");
        render();
        $("#ai-question").focus();
      } catch (err) {
        status("#ai-key-status", A.explain(err, sdk), "error");
      } finally {
        button.disabled = false;
      }
    });
    $("#ai-forget").addEventListener("click", () => {
      working?.abort();
      client = null;
      chat = [];
      ready.hidden = true;
      render();
      toast("The key and this conversation are gone from this page.");
    });

    // ---------- questions ----------
    function exchange(c) {
      const looked = [...new Set(c.steps)].join(", ");
      return el(
        "li",
        null,
        el("p", { class: "asked", text: c.question }),
        el("div", { class: "answer" }, el("p", { class: "answer-text", text: c.answer }), el("p", { class: "hint", text: `${looked ? `${looked}. ` : ""}Cost ${money(c.cost)}.` }))
      );
    }
    function askNow(question) {
      if (!question.trim()) return;
      run("#ai-status", $("#ai-ask"), "Thinking…", async (signal) => {
        const r = await A.ask({ client, sdk, ctx, question, history: chat, signal, onStep: (s) => status("#ai-status", `${s}…`) });
        chat = [...chat, { question: question.trim(), answer: r.answer, steps: r.steps, cost: r.cost }];
        const box = $("#ai-question");
        if (box.value.trim() === question.trim()) box.value = ""; // anything else is their next question
        status("#ai-status", "");
        renderChat();
        announce(r.answer);
        $("#ai-chat").lastElementChild?.scrollIntoView({ block: "nearest" });
      });
    }
    $("#ai-ask-form").addEventListener("submit", (e) => {
      e.preventDefault();
      stopOr($("#ai-ask"), () => askNow($("#ai-question").value));
    });
    $("#ai-question").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      if (!working) askNow(e.target.value);
    });

    // ---------- a delivery ----------
    const photo = $("#ai-photo");
    const ready = $("#ai-ready");
    photo.addEventListener("change", () => ($("#ai-photo-name").textContent = photo.files[0]?.name || ""));
    $("#ai-delivery-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const button = $("#ai-read");
      stopOr(button, () =>
        run("#ai-delivery-status", button, "Reading…", async (signal) => {
          const image = photo.files[0] ? await shrink(photo.files[0]) : null;
          const r = await A.readDelivery({ client, ctx, text: $("#ai-delivery").value, image, signal });
          if (!r.lines.length) throw new A.AssistantError("Claude didn't find any food in that.");
          e.target.reset();
          $("#ai-photo-name").textContent = "";
          const open = () => {
            ready.hidden = true;
            ctx.fillDelivery(r.lines, r.dropped);
          };
          status("#ai-delivery-status", `Read ${r.lines.length} ${r.lines.length === 1 ? "line" : "lines"}. Cost ${money(r.cost)}.`);
          if (ctx.here()) return open();
          // They have moved on to something else, so don't pull them away from it.
          ready.hidden = false;
          ready.onclick = open;
          toast("Claude has read the delivery. The list is waiting under Ask Claude.");
        })
      );
    });

    function renderChat() {
      fill($("#ai-chat"), chat.map(exchange));
      fill($("#ai-examples"), chat.length ? null : EXAMPLES.map((t) => el("button", { type: "button", class: "chip", text: t, onclick: () => askNow(t) })));
    }
    function render() {
      $("#ai-connect").hidden = !!client;
      $("#ai-on").hidden = !client;
      if (client) renderChat();
    }

    return {
      render,
      on: () => !!client,
      /** Rewrite a letter. Returns { text, note }, or throws words for the person. */
      async letter(prompt, draft) {
        try {
          const r = await A.writeRequest({ client, prompt });
          const lost = A.lostNumbers(draft, r.text);
          const check = lost.length ? `Check it: ${lost.slice(0, 5).join(", ")} ${lost.length === 1 ? "is" : "are"} in your draft but not in this version.` : "Read it through before you send it.";
          return { text: r.text, note: `Rewritten, ${money(r.cost)}. ${check}` };
        } catch (e) {
          throw new Error(A.explain(e, sdk));
        }
      },
    };
  }

  root.PantryAssistantScreen = { create };
})(window);
