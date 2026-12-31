/*
 * Pantry Inventory Tracker: the setup questionnaire.
 *
 * Six short steps, one at a time. Answers are kept on this device as they are
 * typed, so it can be left and finished later. The last step sets up the
 * tracker, and offers a copy of the answers to send. The rules are in setup.js.
 */
(function (root) {
  "use strict";
  const L = root.PantryLogic;
  const CATALOG = root.PantryCatalog;
  const Setup = root.PantrySetup;
  const { $, el, fill, icon, plural, flash, stepper } = root.PantryUI;

  /** Common foods as tick boxes, by category. `state(food)` returns { checked, disabled }. */
  function foodTicks(state) {
    return L.CATEGORIES.map((c) => [c, CATALOG.filter((x) => x.category === c)])
      .filter(([, list]) => list.length)
      .map(([c, list]) =>
        el(
          "fieldset",
          { class: "ticks" },
          el("legend", { text: c }),
          ...list.map((food) => {
            const { checked, disabled } = state(food);
            const box = el("input", { type: "checkbox", value: food.name, disabled });
            box.checked = !!checked;
            return el("label", null, box, food.name);
          })
        )
      );
  }

  const STEPS = [
    { title: "Your pantry", hint: "This goes on your reports and donation requests.", draw: drawPantry },
    { title: "How it works today", hint: "This helps whoever is helping you set up. Skip anything you like.", draw: drawWork },
    { title: "What do you carry?", hint: "Tick the foods you usually have, even if you're out right now.", draw: drawFoods },
    { title: "What goes in a usual bag?", hint: "How many of each does one household usually get? Leave out anything that varies.", draw: drawBag },
    { title: "How much do you like to keep?", hint: "The tracker tells you when you drop below these numbers.", draw: drawTargets },
    { title: "Check your answers", draw: drawCheck },
  ];

  let ctx;
  let a; // the answers

  const save = () => ctx.store.saveSetup(a);
  const ownItems = () => Setup.withoutSample(ctx.data()).items;
  const foods = () => Setup.foodList(a, ownItems());

  function textField(label, name, props) {
    return el("label", null, label, el("input", { name, value: a[name], oninput: (e) => ((a[name] = e.target.value), save()), ...props }));
  }

  // ---------- the steps ----------
  function drawPantry() {
    const s = Setup.withoutSample(ctx.data()).settings;
    for (const k of ["pantryName", "contactName", "contactInfo"]) a[k] ||= s[k];
    return [
      textField("Pantry name", "pantryName", { maxlength: "80", autocomplete: "organization" }),
      textField("Your name", "contactName", { maxlength: "80", autocomplete: "name" }),
      textField("Email or phone", "contactInfo", { maxlength: "120" }),
      el("p", { class: "hint", text: "Nothing here is about the people you serve, and the tracker never asks for that." }),
    ];
  }

  function drawWork() {
    const sharing = el("p", { class: "setup-tip", role: "status" });
    const tip = () => {
      const several = a.devices.length > 1 || a.who === "few" || a.who === "shift";
      sharing.textContent = several ? "Each phone or computer keeps its own list. Pick one that everyone shares." : "";
    };
    tip();
    return [
      ...Setup.QUESTIONS.map((q) =>
        el(
          "fieldset",
          { class: "ticks choices" },
          el("legend", { text: q.ask }),
          ...Object.entries(q.options).map(([k, text]) => {
            const box = el("input", {
              type: q.many ? "checkbox" : "radio",
              name: `setup-${q.key}`,
              value: k,
              onchange: (e) => {
                if (q.many) a[q.key] = e.target.checked ? [...a[q.key], k] : a[q.key].filter((x) => x !== k);
                else a[q.key] = k;
                tip();
                save();
              },
            });
            box.checked = q.many ? a[q.key].includes(k) : a[q.key] === k;
            return el("label", null, box, text);
          }),
          q.key === "devices" ? sharing : null
        )
      ),
      el(
        "label",
        null,
        "What's the hardest part of keeping track today?",
        el("textarea", { rows: "3", maxlength: "500", value: a.hardest, oninput: (e) => ((a.hardest = e.target.value), save()) })
      ),
    ];
  }

  function drawFoods() {
    const have = new Set(ownItems().map((i) => Setup.key(i.name)));
    const list = el("div");
    const usual = CATALOG.filter((f) => f.starter && !have.has(Setup.key(f.name))).map((f) => f.name);
    const some = el("button", { type: "button", id: "setup-usual", text: "Tick the usual ones", onclick: () => tick([...new Set([...a.foods, ...usual])]) });
    const none = el("button", { type: "button", text: "Untick all", onclick: () => tick([]) });
    /** Switch off a button that would change nothing. */
    const buttons = () => {
      some.disabled = usual.every((n) => a.foods.includes(n));
      none.disabled = !a.foods.length;
    };
    const redraw = () => fill(list, ...foodTicks((f) => ({ checked: a.foods.includes(f.name) || have.has(Setup.key(f.name)), disabled: have.has(Setup.key(f.name)) })));
    list.addEventListener("change", (e) => {
      const { value, checked } = e.target;
      a.foods = checked ? [...a.foods, value] : a.foods.filter((n) => n !== value);
      save();
      buttons();
    });
    const tick = (names) => {
      a.foods = names;
      save();
      redraw();
      buttons();
    };
    redraw();
    buttons();
    return [
      have.size ? el("p", { class: "setup-tip", text: `You already have ${plural(have.size, "item")} in the tracker. They stay as they are.` }) : null,
      el(
        "div",
        { class: "actions" },
        some,
        none
      ),
      list,
      el(
        "label",
        null,
        "Anything else? One on each line",
        el("textarea", { id: "setup-other", rows: "4", maxlength: "4000", placeholder: "Masa harina\nCoconut milk (13.5 oz)", value: a.otherFoods, oninput: (e) => ((a.otherFoods = e.target.value), save()) })
      ),
    ];
  }

  const foodRow = (food, control) => el("div", { class: "row" }, el("div", { class: "row-main" }, el("div", { class: "row-text" }, el("strong", { text: food.name }), el("div", { class: "meta", text: food.unit })), el("div", { class: "row-controls" }, control)));
  const noFoods = () => el("p", { class: "setup-tip", text: "Go back and tick some foods first, or skip this step." });

  function drawBag() {
    const list = foods();
    if (!list.length) return [noFoods()];
    return [
      el(
        "div",
        { class: "rows items" },
        ...list.map((food) => {
          const k = Setup.key(food.name);
          const change = (v) => {
            a.bag[k] = v;
            save();
            s.refresh();
          };
          const s = stepper({ label: food.name, get: () => a.bag[k] || "", set: change, step: (d) => change(String(Math.max(0, L.round2((Number(a.bag[k]) || 0) + d)) || "")) });
          s.refresh();
          return foodRow(food, s.node);
        })
      ),
    ];
  }

  function drawTargets() {
    const list = foods();
    const boxes = list.map((food) => {
      const k = Setup.key(food.name);
      const box = el("input", {
        type: "number",
        min: "0",
        step: "any",
        inputmode: "decimal",
        class: "setup-target",
        "aria-label": `${food.name}, how many to keep`,
        value: Setup.targetFor(a, food),
        oninput: (e) => {
          a.targets[k] = e.target.value;
          save();
        },
      });
      return { food, box };
    });
    const suggest = () => {
      save();
      for (const { food, box } of boxes) box.value = Setup.targetFor(a, food);
    };
    const inBags = list.some((f) => Setup.inBag(a, f));
    return [
      el(
        "div",
        { class: "inline" },
        el("label", null, "Households in a usual week", el("input", { id: "setup-households", type: "number", min: "0", inputmode: "numeric", value: a.households, oninput: (e) => ((a.households = e.target.value), suggest()) })),
        el(
          "label",
          null,
          "Weeks of food to keep on hand",
          (() => {
            const pick = el("select", { id: "setup-weeks", onchange: (e) => ((a.weeks = Number(e.target.value)), suggest()) }, ...Setup.WEEKS.map((w) => el("option", { value: String(w), text: plural(w, "week") })));
            pick.value = String(a.weeks);
            return pick;
          })()
        )
      ),
      el("p", {
        class: "hint",
        text: inBags
          ? "The numbers below are your usual bag, times households, times weeks. Change any of them, or leave one blank to skip it."
          : "Type a number for the foods you never want to run out of. Leave the rest blank.",
      }),
      list.length ? el("div", { class: "rows items" }, ...boxes.map(({ food, box }) => foodRow(food, box))) : noFoods(),
    ];
  }

  /** Every answer, grouped by step, each group with one way back to change it. */
  function answerList() {
    const rows = Setup.summary(a, ownItems());
    return STEPS.slice(0, -1).map((s, n) =>
      el(
        "div",
        { class: "setup-group" },
        el("div", { class: "toolbar" }, el("h3", { text: s.title }), el("button", { type: "button", class: "link", text: "Change", "aria-label": `Change: ${s.title}`, onclick: () => goTo(n) })),
        el("dl", null, ...rows.filter((r) => r.step === n).flatMap((r) => [el("dt", { text: r.label }), el("dd", null, r.text || el("span", { class: "hint", text: "Left blank" }))]))
      )
    );
  }

  function sendBox() {
    const status = el("p", { class: "status", role: "status" });
    const text = () => Setup.answersText(a, ownItems());
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(text());
        flash(status, "Copied. Paste it into an email or a text.");
      } catch {
        flash(status, "This browser blocked copying. Select the answers on this page instead.", "error");
      }
    };
    const share = async () => {
      try {
        await navigator.share({ title: "Pantry setup answers", text: text() });
        flash(status, "Sent.");
      } catch (e) {
        if (e.name !== "AbortError") copy();
      }
    };
    return el(
      "div",
      { class: "box", id: "setup-send" },
      el("h3", { text: "Send a copy of your answers" }),
      el("p", { class: "hint", text: "Is someone helping you set this up? Send them your answers. They stay on this device unless you send them." }),
      el(
        "div",
        { class: "actions" },
        navigator.share ? el("button", { type: "button", id: "setup-share", text: "Send my answers", onclick: share }) : null,
        el("button", { type: "button", id: "setup-copy", text: "Copy my answers", onclick: copy })
      ),
      status
    );
  }

  function drawCheck() {
    const sample = Setup.hasSample(ctx.data());
    return [
      sample ? el("p", { class: "setup-tip", text: "The made-up sample data will be cleared out when you finish." }) : null,
      ...answerList(),
      sendBox(),
    ];
  }

  function drawDone() {
    return [
      el("p", { class: "setup-tip" }, icon("check"), "Your tracker is set up. Next, count what's on your shelves."),
      el("div", { class: "actions" }, el("a", { class: "button primary", href: "#count", text: "Count shelves" }), el("button", { type: "button", id: "setup-again", text: "Change my answers", onclick: () => ((a.done = false), goTo(0)) })),
      ctx.canShare() ? el("p", { class: "hint" }, "More than one person? ", el("a", { href: "#team", text: "Share it with your team" }), " so everyone can log from their own phone.") : null,
      sendBox(),
    ];
  }

  // ---------- moving through it ----------
  function goTo(step) {
    a.step = step;
    save();
    render();
    root.scrollTo(0, 0);
    $("#setup-h").focus({ preventScroll: true });
  }

  function finish() {
    const before = ctx.data();
    const { data, added } = Setup.applySetup(a, before);
    const message = added ? `Added ${plural(added, "item")} to your inventory.` : "Your answers are saved.";
    const undo = () => {
      a.done = false;
      save();
      setTimeout(ctx.refresh);
    };
    a.done = true;
    if (!ctx.act((d) => Object.assign(d, data), message, undo)) {
      a.done = false;
      return render();
    }
    ctx.refresh();
    goTo(STEPS.length - 1);
  }

  function next() {
    // With no foods there is nothing to ask about bags or amounts.
    if (a.step === 2 && !foods().length) return goTo(5);
    if (a.step === STEPS.length - 1) return finish();
    goTo(a.step + 1);
  }
  const back = () => goTo(a.step === 5 && !foods().length ? 2 : a.step - 1);

  function render() {
    const step = STEPS[a.step];
    const last = a.step === STEPS.length - 1;
    $("#setup-h").textContent = a.done ? "You're set up" : step.title;
    $("#setup-count").textContent = a.done ? "" : `Step ${a.step + 1} of ${STEPS.length}`;
    $("#setup-progress").hidden = a.done;
    $("#setup-progress").value = a.step + 1;
    $("#setup-hint").textContent = a.done ? "" : step.hint || "";
    fill($("#setup-body"), ...(a.done ? drawDone() : step.draw()));
    $("#setup-bar").hidden = a.done;
    $("#setup-back").hidden = a.step === 0;
    $("#setup-next").textContent = last ? "Set up my tracker" : "Next";
  }

  root.PantrySetupScreen = {
    foodTicks,
    /** ctx: data(), store, act(mutate, message, onUndo), refresh() after the pantry's details change, canShare() */
    create(context) {
      ctx = context;
      a = Setup.normalizeAnswers(ctx.store.loadSetup());
      $("#setup-next").addEventListener("click", next);
      $("#setup-back").addEventListener("click", back);
      // Enter moves to the next box, and never skips a step by accident.
      $("#setup-body").addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
        e.preventDefault();
        const boxes = [...$("#setup-body").querySelectorAll("input:not([type=checkbox]):not([type=radio])")];
        (boxes[boxes.indexOf(e.target) + 1] || $("#setup-next")).focus();
      });
      return {
        render,
        /** Where someone stopped, or null if they haven't started or have finished. */
        unfinished: () => (!a.done && a.step > 0 ? { step: a.step + 1, of: STEPS.length } : null),
        reset() {
          a = Setup.normalizeAnswers(null);
          ctx.store.saveSetup(null);
        },
      };
    },
  };
})(window);
