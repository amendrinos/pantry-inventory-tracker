/*
 * Pantry Inventory Tracker: the "Share with your team" screen.
 *
 * Draws what team.js says and passes taps back to it. It also decides when to
 * check for changes: often while someone is using the app, rarely when it is
 * just open, and never in the background.
 */
(function (root) {
  "use strict";
  const Setup = root.PantrySetup;
  const { $, el, fill, svg, icon, fmtNum, plural, flash, toast, armed, announce } = root.PantryUI;

  let ctx;
  let team;
  let drawn = ""; // which view is on the page, so arriving changes don't redraw it under someone's finger
  let want = ""; // "start" or "link", once someone has said which
  let creating = true; // the account form: a new account, or one they already have
  let typedEmail = "";

  const page = () => location.href.split("#")[0];
  const pantryName = () => ctx.data().settings.pantryName;
  const own = () => Setup.withoutSample(ctx.data());

  // ---------- small pieces ----------
  const status = () => $("#team-status");
  /** Run something slow from a button: no double taps, and problems are shown beside it. */
  async function work(btn, doing, fn, where) {
    const out = where || status();
    const label = btn.textContent;
    flash(out, "");
    btn.disabled = true;
    btn.textContent = doing;
    try {
      return await fn();
    } catch (e) {
      flash(out, e.kind ? e.message : "Something went wrong. Please try again.", "error");
      return undefined;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
  const button = (text, onclick, props) => el("button", { type: "button", text, onclick: (e) => onclick(e.currentTarget), ...props });
  const field = (label, props) => el("label", null, label, el("input", props));

  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      toast(done);
    } catch {
      toast("The browser blocked copying. Use Send, or the QR code.", { tone: "error" });
    }
  }

  /** A QR code, drawn on this device. */
  async function qr(text) {
    const Z = await root.PantryScan.loadZXing();
    const m = new Z.QRCodeWriter().encode(text, Z.BarcodeFormat.QR_CODE, 0, 0, new Map([[Z.EncodeHintType.MARGIN, 0]]));
    const n = m.getWidth();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m.get(x, y)) d += `M${x} ${y}h1v1h-1z`;
    return svg("svg", { viewBox: `-4 -4 ${n + 8} ${n + 8}`, class: "qr", role: "img", "aria-label": "QR code for the link", "shape-rendering": "crispEdges" }, svg("rect", { x: -4, y: -4, width: n + 8, height: n + 8, fill: "#fff" }), svg("path", { d, fill: "#000" }));
  }

  /** Ways to hand a link over: send, copy, or a code to scan. */
  function linkActions(link, message, name) {
    const canSend = !!navigator.share;
    const box = el("div", { class: "qrbox" });
    const code = el("details", { class: "wide" }, el("summary", { text: "Show a QR code to scan" }), box);
    code.addEventListener("toggle", async () => {
      if (!code.open || box.childNodes.length) return;
      try {
        box.replaceChildren(await qr(link));
      } catch {
        box.replaceChildren(el("p", { class: "hint", text: "The QR code couldn't be drawn. Send or copy the link instead." }));
      }
    });
    return [
      el(
        "div",
        { class: "actions" },
        canSend &&
          button(`Send ${name}`, () => navigator.share({ title: "Pantry inventory", text: message, url: link }).catch((e) => e.name !== "AbortError" && copyText(link, "Link copied.")), { class: "primary" }),
        button(`Copy ${name}`, () => copyText(`${message} ${link}`, "Copied. Paste it in a text or email."), { class: canSend ? "" : "primary" })
      ),
      code,
    ];
  }

  // ---------- the account form ----------
  function accountForm(after, { email, fixed } = {}) {
    const isNew = creating && !fixed;
    const out = el("p", { class: "status", role: "status" });
    const form = el(
      "form",
      { class: "account", novalidate: true },
      isNew && field("Your name", { name: "name", maxlength: "40", autocomplete: "name", required: true }),
      field("Email", { name: "email", type: "email", maxlength: "320", autocomplete: "username", inputmode: "email", value: email || typedEmail, readonly: fixed, required: true }),
      field(isNew ? "Choose a password" : "Password", { name: "password", type: "password", maxlength: "200", autocomplete: isNew ? "new-password" : "current-password", required: true }),
      isNew && el("p", { class: "hint", text: "At least 10 characters. A few random words work well." }),
      out,
      el(
        "div",
        { class: "actions" },
        el("button", { type: "submit", class: "primary", text: isNew ? "Create account" : "Sign in" }),
        !isNew &&
          button("Forgot your password?", (btn) =>
            work(btn, "Sending…", async () => {
              const to = form.elements.email.value.trim();
              if (!to) return flash(out, "Enter your email first.", "error");
              await team.resetPassword(to);
              return flash(out, `If ${to} has an account, a link to set a new password is on its way. Check the spam folder too.`);
            }, out), { class: "link" })
      ),
      !fixed &&
        el(
          "p",
          { class: "switch" },
          isNew ? "Already have an account? " : "New here? ",
          button(isNew ? "Sign in" : "Create an account", () => {
            typedEmail = form.elements.email.value;
            creating = !isNew;
            draw();
            $("#team-body form input")?.focus();
          }, { class: "link" })
        )
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const f = form.elements;
      const details = { name: f.name?.value, email: f.email.value, password: f.password.value };
      typedEmail = details.email;
      work($("button[type=submit]", form), isNew ? "Creating…" : "Signing in…", async () => {
        if (isNew) await team.signUp(details);
        else await team.signIn(details);
        await after();
      }, out);
    });
    return form;
  }

  // ---------- the views ----------
  const VIEWS = {
    intro: () => ({
      title: "Share with your team",
      body: [
        el("p", { text: "Everyone at your pantry can use the same inventory from their own phone or computer. When one person logs food, the others see it within about 15 seconds." }),
        el(
          "ul",
          { class: "ticklist" },
          ...[
            "Each person signs in with their own email, and the history shows who logged what.",
            "Your inventory is locked on this device before it is sent. Only your team can open it. The people who run this site can't.",
            "It keeps working without a connection, and catches up later.",
          ].map((t) => el("li", null, icon("check"), el("span", { text: t })))
        ),
        el(
          "div",
          { class: "actions" },
          button("Share this inventory", () => ((want = "start"), draw()), { class: "primary", id: "team-want-start" }),
          button("I have an invite link", () => ((want = "link"), draw()), { id: "team-want-link" })
        ),
        privacy(),
      ],
    }),
    link: () => {
      const form = el(
        "form",
        { novalidate: true },
        field("Paste your invite link", { name: "link", autocomplete: "off", autocapitalize: "none", spellcheck: "false" }),
        el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Continue" }), button("Back", () => ((want = ""), draw())))
      );
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        creating = true;
        if (!team.openLink(form.elements.link.value)) flash(status(), "That isn't a complete invite link. Copy the whole link and try again.", "error");
      });
      return { title: "Join your pantry", body: [el("p", { text: "Tapping the link your coordinator sent usually opens this page ready to go. If you put the tracker on your home screen, paste the link here instead." }), form] };
    },
    account: () => ({
      title: creating ? "Create your account" : "Sign in",
      body: [el("p", { text: "You'll be the coordinator: you invite people, and you can remove them." }), accountForm(async () => {}), button("Back", () => ((want = ""), draw()), { class: "link" })],
    }),
    invited: () => ({
      title: "You're invited to a pantry",
      body: [
        el("p", { text: creating ? "Create an account to see the pantry's inventory on this device." : "Sign in to see the pantry's inventory on this device." }),
        accountForm(joinIfEmpty),
        button("Don't join", () => (team.dropLink(), (want = "")), { class: "link" }),
        privacy(),
      ],
    }),
    join: () => {
      const n = own().items.length;
      return {
        title: "Join the pantry",
        body: [
          el("p", { text: `Signed in as ${team.who().email}.` }),
          n ? el("p", { class: "setup-tip" }, `This device already has ${plural(n, "item")} of its own. Joining replaces ${n === 1 ? "it" : "them"} with the pantry's inventory.`) : null,
          el(
            "div",
            { class: "actions" },
            button("Join", (btn) => (!n || armed(btn, "Press again to replace what's here")) && join(btn), { class: "primary", id: "team-join" }),
            n ? button("Save a backup first", () => ctx.backup()) : null,
            button("Don't join", () => (team.dropLink(), (want = "")))
          ),
        ],
      };
    },
    confirm: () => ({
      title: "Check your email",
      body: [
        el("p", null, "We sent a link to ", el("strong", { text: team.who().email }), ". Open it, then come back here. If you don't see it, look in the spam folder."),
        el(
          "div",
          { class: "actions" },
          button("I've opened the link", (btn) => work(btn, "Checking…", async () => {
            if (!(await team.checkConfirmed())) flash(status(), "Not confirmed yet. Open the link in the email, then press this again.", "error");
          }), { class: "primary", id: "team-confirmed" }),
          button("Send it again", (btn) => work(btn, "Sending…", async () => (await team.resendConfirmation(), flash(status(), "Sent. It can take a few minutes.")))),
          button("Use a different email", () => (team.signOut(), (creating = true)), { class: "link" })
        ),
      ],
    }),
    start: () => {
      const d = own();
      const things = [plural(d.items.length, "item"), plural(d.transactions.length, "history entry", "history entries"), d.bags.length ? plural(d.bags.length, "standard bag") : ""].filter(Boolean);
      return {
        title: "Share this inventory",
        body: [
          el("p", { text: `Signed in as ${team.who().email}.` }),
          el("p", { text: d.items.length ? `Your team will get everything on this device: ${things.join(", ").replace(/, ([^,]*)$/, " and $1")}.` : "There's nothing in the inventory yet. You can share now and fill it in together." }),
          Setup.hasSample(ctx.data()) ? el("p", { class: "hint", text: "The made-up sample data is cleared first." }) : null,
          el(
            "div",
            { class: "actions" },
            button("Start sharing", (btn) => work(btn, "Starting…", async () => {
              await team.start(own());
              toast("Your inventory is shared. Now invite your team.");
            }), { class: "primary", id: "team-start" }),
            button("I have an invite link", () => ((want = "link"), draw())),
            button("Sign out", () => team.signOut(), { class: "link" })
          ),
        ],
      };
    },
    stranded: () => ({
      title: "Get your pantry's inventory",
      body: [el("p", { text: "You're on a team, but this device's copy of the inventory is missing. Fetch it again to carry on." }), el("div", { class: "actions" }, button("Fetch it", (btn) => work(btn, "Fetching…", () => team.refetch()), { class: "primary" }), button("Sign out", () => team.signOut(true)))],
    }),
    again: () => ({
      title: "Please sign in again",
      body: [
        el("p", { text: team.pending() ? `${plural(team.pending(), "change")} on this device will be sent as soon as you do. Nothing is lost.` : "Sign in to keep getting your team's changes." }),
        accountForm(async () => {}, { email: team.who().email, fixed: true }),
      ],
    }),
    on: () => {
      const lead = team.who().role === "lead";
      return {
        title: pantryName() ? `${pantryName()} team` : "Your team",
        body: [el("p", { id: "team-now", class: "teamnow" }), el("div", { class: "actions", id: "team-now-actions" })],
        more: [
          lead && el("div", { class: "box", id: "team-invite" }, el("h2", { text: "Invite people" }), el("div", { id: "team-invite-body" }, el("p", { class: "hint", text: "Loading…" }))),
          lead && el("div", { class: "box" }, el("h2", { text: "People" }), el("ul", { class: "plainlist", id: "team-people" }, el("li", { class: "hint", text: "Loading…" }))),
          yourself(),
        ],
        after: lead ? () => (loadInvite(), loadPeople()) : null,
      };
    },
  };

  function privacy() {
    return el(
      "details",
      null,
      el("summary", { text: "What is stored online, and who can see it" }),
      el(
        "ul",
        null,
        ...[
          "Your inventory, history and people's names are locked with a key that only your team's devices have. Google stores the locked copy.",
          "Each person's email address is not locked, because it's how they sign in. Your coordinator, Google and the person who runs this site can see it.",
          "When changes were made, and by which account, is not locked either.",
          "Google handles passwords. This app never stores them.",
          "Nobody can recover the key. Keep a backup file, so that losing every device doesn't mean losing the inventory.",
        ].map((t) => el("li", { text: t }))
      )
    );
  }

  // ---------- joining ----------
  const join = (btn) =>
    work(btn, "Joining…", async () => {
      await team.join((n) => (btn.textContent = `Joining… ${fmtNum(n)} changes`));
      toast(`You're in. This device now shares ${pantryName() || "the pantry"}'s inventory.`);
    });
  /** Nothing to lose on this device, so there is nothing more to ask. */
  async function joinIfEmpty() {
    if (own().items.length || !team.who()?.link) return;
    draw();
    await join($("#team-join"));
  }

  // ---------- inviting ----------
  function drawInvite(i) {
    const box = $("#team-invite-body");
    if (!box) return;
    const out = el("p", { class: "status", role: "status" });
    if (!i.link) {
      return fill(
        box,
        el("p", { text: "Make one link and send it to everyone on your team. It works for 7 days, and you can cancel it any time." }),
        out,
        el("div", { class: "actions" }, button("Make an invite link", (btn) => work(btn, "Making…", async () => drawInvite(await team.newInvite(page())), out), { class: "primary", id: "team-new-invite" }))
      );
    }
    const until = new Date(i.until).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    fill(
      box,
      el("p", { text: `This link works until ${until}. Anyone who has it can join, so send it only to your team.` }),
      ...linkActions(i.link, `Join ${pantryName() || "our pantry"}'s inventory:`, "invite"),
      out,
      button("Cancel this link", (btn) => armed(btn, "Press again to cancel it") && work(btn, "Cancelling…", async () => (await team.cancelInvite(), drawInvite({ link: "" })), out), { class: "link" })
    );
  }
  async function loadInvite() {
    try {
      drawInvite(await team.invite(page()));
    } catch (e) {
      fill($("#team-invite-body"), el("p", { class: "hint", text: e.kind === "offline" ? "Connect to the internet to invite people." : "The invite couldn't be loaded." }), button("Try again", loadInvite));
    }
  }

  // ---------- people ----------
  async function loadPeople() {
    const list = $("#team-people");
    let people;
    try {
      people = await team.people();
    } catch (e) {
      return list?.replaceChildren(el("li", null, el("span", { class: "hint", text: e.kind === "offline" ? "Connect to the internet to see your team." : "The list couldn't be loaded." }), button("Try again", loadPeople)));
    }
    if (!list?.isConnected) return undefined;
    const change = (p, role, done) => (btn) =>
      armed(btn, "Press again") &&
      work(btn, "Saving…", async () => {
        await team.setRole(p.uid, role);
        toast(done);
        loadPeople();
        if (role === "removed") loadInvite();
      }, $("#team-status"));
    const row = (p) => {
      const name = p.name || p.email;
      return el(
        "li",
        null,
        el(
          "div",
          { class: "alert-text" },
          el("strong", { text: name }),
          p.me ? " (you)" : "",
          " ",
          el("span", { class: `badge ${p.role === "lead" ? "new" : ""}`, text: { lead: "Coordinator", member: "Volunteer", removed: "Removed" }[p.role] }),
          " ",
          p.confirmed || p.role === "removed" ? null : el("span", { class: "badge soon", text: "Email not confirmed" }),
          el("div", { class: "meta", text: p.email })
        ),
        p.me || p.role === "removed"
          ? null
          : el(
              "div",
              { class: "actions" },
              p.role === "member"
                ? button("Make coordinator", change(p, "lead", `${name} is now a coordinator.`), { class: "small" })
                : button("Make volunteer", change(p, "member", `${name} is now a volunteer.`), { class: "small" }),
              button("Remove", change(p, "removed", `${name} was removed. Open invite links were cancelled too.`), { class: "small danger", "aria-label": `Remove ${name}` })
            )
      );
    };
    list.replaceChildren(...people.map(row));
    return undefined;
  }

  // ---------- this person ----------
  function yourself() {
    const me = team.who();
    const lead = me.role === "lead";
    const out = el("p", { class: "status", role: "status" });
    const nameForm = el("form", { class: "withbtn nameform", novalidate: true }, field("Your name in the history", { name: "name", maxlength: "40", value: me.name, autocomplete: "name" }), el("button", { type: "submit", text: "Save" }));
    nameForm.addEventListener("submit", (e) => {
      e.preventDefault();
      work($("button", nameForm), "Saving…", async () => (await team.rename(nameForm.elements.name.value), toast("Name saved.")), out);
    });
    const also = el("input", { type: "checkbox" });
    const leaving = async (btn, fn, doing) => {
      await work(btn, doing, fn, out);
      if (team.on() && team.pending()) {
        out.append(" ", button(`Sign out and lose ${plural(team.pending(), "change")}`, (b) => armed(b, "Press again to lose them") && team.signOut(true), { class: "small danger" }));
      }
    };
    return el(
      "div",
      { class: "box" },
      el("h2", { text: "You" }),
      el("p", { class: "hint", text: `Signed in as ${me.email}.` }),
      me.confirmed
        ? null
        : el(
            "p",
            null,
            "Please confirm your email with the link we sent, so you can reset your password if you forget it. ",
            button("Send it again", (btn) => work(btn, "Sending…", async () => ((await team.checkConfirmed()) ? drawAgain() : (await team.resendConfirmation(), flash(out, "Sent. Check the spam folder too."))), out), { class: "link" })
          ),
      nameForm,
      el(
        "details",
        null,
        el("summary", { text: "Use it on your other phone or computer" }),
        el("p", { text: "Open this link there, then sign in with the same email and password. For anyone who isn't on the team, the link does nothing." }),
        ...linkActions(team.deviceLink(page()), "My pantry inventory link:", "link")
      ),
      el(
        "details",
        { id: "team-leave" },
        el("summary", { text: lead ? "Sign out, leave, or stop sharing" : "Sign out or leave" }),
        el("p", { text: "Signing out clears the inventory from this device. You stay on the team, and can come back with a link from a teammate." }),
        el("div", { class: "actions" }, button("Sign out of this device", (btn) => armed(btn, "Press again to sign out") && leaving(btn, () => team.signOut(), "Signing out…"), { id: "team-sign-out" })),
        el("p", { class: "gap", text: "Leaving takes you off the team for good, unless you're invited again." }),
        el("label", { class: "check" }, also, "Also delete my account"),
        el("div", { class: "actions" }, button("Leave the team", (btn) => armed(btn, "Press again to leave") && leaving(btn, () => team.leave(also.checked), "Leaving…"), { class: "danger" })),
        lead && el("p", { class: "gap", text: "Stopping deletes the online copy. Each device keeps the inventory it has, and no longer hears from the others." }),
        lead && el("div", { class: "actions" }, button("Stop sharing for everyone", (btn) => armed(btn, "Press again to stop for everyone") && leaving(btn, () => team.stopForAll(), "Stopping…"), { class: "danger", id: "team-stop" }))
      ),
      out
    );
  }

  // ---------- drawing ----------
  function view() {
    const w = team.who();
    if (team.on()) return team.status().state === "signed-out" ? "again" : "on";
    if (w?.stranded) return "stranded";
    if (w?.link) return w.uid ? "join" : "invited";
    if (want === "link") return "link";
    if (!w?.uid) return want === "start" ? "account" : "intro";
    return w.confirmed ? "start" : "confirm";
  }

  function draw() {
    if (!ctx.visible()) return;
    const v = view();
    const w = team.who();
    // Someone opening their own link on a second device already has an account.
    if (v === "invited" && !drawn.startsWith("invited")) creating = w.inviteOpen;
    const key = [v, v === "on" ? `${w.role} ${w.confirmed}` : "", ["account", "invited"].includes(v) ? creating : ""].join();
    if (key === drawn && $("#team-body").childNodes.length) return drawNow();
    const moved = drawn && drawn.split(",")[0] !== v;
    drawn = key;
    const { title, body, more, after } = VIEWS[v]();
    $("#team-h").textContent = title;
    flash(status(), "");
    fill($("#team-body"), ...body);
    fill($("#team-more"), ...(more || []));
    drawNow();
    if (after) after();
    if (moved) {
      root.scrollTo(0, 0);
      $("#team-h").focus({ preventScroll: true });
    }
  }
  const drawAgain = () => ((drawn = ""), draw());

  function ago(ms) {
    const min = Math.floor((Date.now() - ms) / 60000);
    return min < 1 ? "just now" : min < 60 ? `${plural(min, "minute")} ago` : `at ${new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  }
  /** { short, long, tone, reload } for the header and the screen. */
  function words() {
    const s = team.status();
    const waiting = s.pending ? `${plural(s.pending, "change")} saved on this device ${s.pending === 1 ? "is" : "are"} waiting to be sent.` : "";
    switch (s.state) {
      case "offline":
        return { short: s.pending ? `Offline, ${s.pending} to send` : "Offline", long: `No connection. Keep working as usual. ${waiting || "New changes will arrive when you're back online."}`, tone: "warn" };
      case "busy":
        return { short: "Waiting", long: `The online storage is busy, so this will be tried again soon. ${waiting}`, tone: "warn" };
      case "signed-out":
        return { short: "Sign in", long: "Please sign in again.", tone: "error" };
      case "update":
        return { short: "Reload", long: s.message, tone: "error", reload: true };
      case "full":
      case "problem":
        return { short: "Not syncing", long: `${s.message} ${waiting}`, tone: "error" };
      case "syncing":
      case "idle":
        return { short: s.pending ? "Sending" : "Checking", long: s.pending ? "Sending your changes…" : "Checking for changes…", tone: "ok" };
      default:
        return { short: "Up to date", long: `Everyone sees the same inventory. Last checked ${ago(s.lastChecked)}.${s.unreadable ? ` ${plural(s.unreadable, "change")} couldn't be read and ${s.unreadable === 1 ? "was" : "were"} skipped.` : ""}`, tone: "ok" };
    }
  }

  function drawNow() {
    const on = team.on();
    const chip = $("#team-chip");
    chip.hidden = !on;
    // The chip in the header leads to the same screen, so the menu entry steps aside.
    $("[data-tab=team]").hidden = on || !team.available;
    document.querySelectorAll(".alone").forEach((n) => (n.hidden = on));
    document.querySelectorAll(".together").forEach((n) => (n.hidden = !on));
    if (!on) return;
    const w = words();
    if (chip.dataset.said !== w.short) {
      chip.dataset.said = w.short;
      chip.dataset.tone = w.tone;
      fill(chip, icon("team"), el("span", { text: w.short }));
      chip.setAttribute("aria-label", `Team sharing: ${w.short}`);
    }
    const now = $("#team-now");
    if (!now) return;
    if (now.textContent !== w.long.trim()) now.textContent = w.long.trim();
    now.dataset.tone = w.tone;
    fill($("#team-now-actions"), w.reload ? button("Reload", () => location.reload(), { class: "primary" }) : w.tone === "ok" ? null : button("Try now", go));
  }

  // ---------- when to check ----------
  let timer = 0;
  let opened = Date.now(); // when the app last came to the front
  function plan() {
    clearTimeout(timer);
    timer = 0;
    if (!team.on() || document.hidden) return;
    const { fails } = team.status();
    const idle = Math.min(ctx.idleFor(), Date.now() - opened);
    // Each check uses a little of the free daily allowance, so slow down when nobody is here.
    const wait = team.holding() ? 1500 : fails ? Math.min(300000, 4000 * 2 ** fails) : idle > 600000 ? 60000 : idle > 120000 ? 30000 : 12000;
    timer = setTimeout(team.holding() ? letIn : go, wait);
  }
  function letIn() {
    team.release();
    plan();
  }
  async function go() {
    clearTimeout(timer);
    timer = 0;
    await team.sync();
    plan();
  }

  root.PantryTeamScreen = {
    /** ctx: team, data(), idleFor(), visible(), backup() */
    create(context) {
      ctx = context;
      team = ctx.team;
      let soon = 0;
      return {
        render: draw,
        /** Something was saved on this device: send it once the person pauses. */
        saved() {
          if (!team.on()) return;
          drawNow();
          clearTimeout(soon);
          soon = setTimeout(go, 500);
        },
        changed() {
          if (ctx.visible()) draw();
          else drawNow();
          if (team.on() && !timer) plan();
        },
        start() {
          document.querySelectorAll(".team-link").forEach((n) => (n.hidden = !team.available));
          drawNow();
          if (!team.available) return;
          const back = async () => {
            if (document.hidden) return clearTimeout(timer);
            opened = Date.now();
            if (team.on()) return go();
            // Back from the email app, perhaps with the link opened.
            if (ctx.visible() && view() === "confirm") await team.checkConfirmed().then((yes) => yes && announce("Email confirmed.")).catch(() => {});
            return undefined;
          };
          document.addEventListener("visibilitychange", back);
          root.addEventListener("online", back);
          root.addEventListener("offline", () => team.on() && go());
          go();
        },
      };
    },
  };
})(window);
