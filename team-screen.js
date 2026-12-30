/*
 * Pantry Inventory Tracker: signing in, and the team's own screen.
 *
 * Draws what team.js says and passes taps back to it. It also decides when to
 * check for changes: often while someone is using the app, rarely when it is
 * just open, and never in the background.
 */
(function (root) {
  "use strict";
  const Setup = root.PantrySetup;
  const { MIN_PASSWORD } = root.PantryAuth;
  const { IDLE_MS } = root.PantryTeam;
  const { $, el, fill, svg, icon, fmtNum, plural, flash, toast, armed, announce, showBanner, openDialog } = root.PantryUI;
  const MINUTE = 60000;

  let ctx;
  let team;
  let drawn = ""; // which view is on the page, so arriving changes don't redraw it under someone's finger
  let want = ""; // "link" once someone has said they have one
  let creating = false; // the account form: a new account, or one they already have
  let typedEmail = "";
  let sent = null; // someone forgot their password and is waiting for the email: { to, how }
  let mail = null; // a link from an email: { mode, code, email }
  let proving = false; // the "confirm it's you" box is open
  let nameless = false; // someone was just let in, and their device hasn't sent their name yet

  const page = () => location.href.split(/[?#]/)[0];
  /** Who Google's emails for this project come from. */
  const SENDER = `noreply@${root.PantryTeamConfig.projectId}.firebaseapp.com`;
  const pantryName = () => ctx.data().settings.pantryName;
  const own = () => Setup.withoutSample(ctx.data());

  // ---------- small pieces ----------
  const status = () => $("#team-status");
  /**
   * Can typing the password sort this out? Anything that changes who has access needs it again after a few minutes.
   * And Google can end a sign-in, which hides a pantry's inventory behind a screen of its own: see VIEWS.again.
   */
  function fixable(e) {
    if (e.kind === "prove") return true;
    const me = team.who();
    return e.kind === "signed-out" && !!me?.uid && !me.over && !proving;
  }
  /** Run something slow from a button: no double taps, and problems are shown beside it. */
  async function work(btn, doing, fn, where) {
    const out = where || status();
    const label = btn.textContent;
    flash(out, "");
    btn.disabled = true;
    btn.textContent = doing;
    try {
      try {
        return await fn();
      } catch (e) {
        if (!fixable(e) || !(await prove(e.code === "SECOND_FACTOR_EXISTS" ? e.message : ""))) throw e;
        return await fn();
      }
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
  const details = (label, ...body) => el("details", null, el("summary", { text: label }), ...body);
  const say = () => el("p", { class: "status", role: "status" });
  /** A form that runs `fn` when it is sent. */
  function formOf(props, children, doing, fn, out) {
    const form = el("form", { novalidate: true, ...props }, ...children);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const btn = $("button[type=submit]", form);
      if (!btn.disabled) work(btn, doing, () => fn(form.elements), out);
    });
    return form;
  }

  let fields = 0;
  /** A password box that can be shown, because long passwords are hard to type blind. */
  function passwordField(label, isNew) {
    const id = `pw-${++fields}`;
    const input = el("input", { id, name: "password", type: "password", maxlength: "200", autocomplete: isNew ? "new-password" : "current-password", autocapitalize: "none", spellcheck: "false", required: true });
    const show = button("Show", () => {
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      show.textContent = hidden ? "Hide" : "Show";
      show.setAttribute("aria-label", hidden ? "Hide password" : "Show password");
    }, { "aria-label": "Show password" });
    return el("div", { class: "field" }, el("label", { for: id, text: label }), el("div", { class: "withbtn" }, input, show));
  }
  const passwordHint = () => el("p", { class: "hint", text: `At least ${MIN_PASSWORD} characters. Four or more random words work well, or let your phone suggest one. It is checked against lists of leaked passwords, without being sent.` });
  const nameField = () => field("Your name", { name: "name", maxlength: "40", autocomplete: "name", required: true });
  const emailField = (value, props) => field("Email", { name: "email", type: "email", maxlength: "320", autocomplete: "username", inputmode: "email", value, required: true, ...props });
  const sharedField = (checked) => el("label", { class: "check" }, el("input", { type: "checkbox", name: "borrowed", checked }), el("span", { text: `This is a shared computer. Sign me out when it isn't used for ${IDLE_MS / MINUTE} minutes.` }));
  const codeField = () => field("6-digit code", { name: "code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", required: true });

  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      toast(done);
    } catch {
      toast("The browser blocked copying. Use Send, or the QR code.", { tone: "error" });
    }
  }

  /** A QR code, drawn on this device. */
  async function qr(text, label) {
    const Z = await root.PantryScan.loadZXing();
    const m = new Z.QRCodeWriter().encode(text, Z.BarcodeFormat.QR_CODE, 0, 0, new Map([[Z.EncodeHintType.MARGIN, 0]]));
    const n = m.getWidth();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m.get(x, y)) d += `M${x} ${y}h1v1h-1z`;
    return svg("svg", { viewBox: `-4 -4 ${n + 8} ${n + 8}`, class: "qr", role: "img", "aria-label": label, "shape-rendering": "crispEdges" }, svg("rect", { x: -4, y: -4, width: n + 8, height: n + 8, fill: "#fff" }), svg("path", { d, fill: "#000" }));
  }

  /** Ways to hand a link over: send, copy, or a code to scan. */
  function linkActions(link, message, name) {
    const canSend = !!navigator.share;
    const box = el("div", { class: "qrbox" });
    const code = el("details", { class: "wide" }, el("summary", { text: "Show a QR code to scan" }), box);
    code.addEventListener("toggle", async () => {
      if (!code.open || box.childNodes.length) return;
      try {
        box.replaceChildren(await qr(link, "QR code for the link"));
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

  // ---------- confirming it's you ----------
  /** Ask for the password (and code, if they use one). True if it was right. `why` is said instead of the usual reason. */
  function prove(why) {
    const dlg = $("#prove-dialog");
    const me = team.who();
    proving = true;
    return new Promise((done) => {
      let ok = false;
      const out = say();
      const finish = () => ((ok = true), dlg.close());
      const second = () => {
        fill($("#prove-body"), formOf({ class: "account" }, [codeField(), out, el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Continue" }))], "Checking…", async (f) => (await team.enterCode(f.code.value), finish()), out));
        $("#prove-body input").focus();
      };
      fill(
        $("#prove-body"),
        el("p", { text: why || "This changes who can get in or how you sign in, so type your password again." }),
        formOf(
          { class: "account" },
          [
            field("Email", { name: "email", type: "email", value: me.email, readonly: true, autocomplete: "username" }),
            passwordField("Password"),
            out,
            el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Continue" }), button("Cancel", () => dlg.close())),
          ],
          "Checking…",
          async (f) => ((await team.signIn({ email: me.email, password: f.password.value, borrowed: me.borrowed })) === "code" ? second() : finish()),
          out
        )
      );
      dlg.addEventListener(
        "close",
        () => {
          team.dropCode();
          proving = false;
          fill($("#prove-body"));
          done(ok);
        },
        { once: true }
      );
      openDialog(dlg);
      $("#prove-body input[name=password]").focus();
    });
  }

  // ---------- the account form ----------
  function accountForm({ fixed } = {}) {
    const isNew = creating && !fixed;
    const out = say();
    const me = team.who();
    const form = formOf(
      { class: "account" },
      [
        isNew && nameField(),
        emailField(fixed ? me.email : typedEmail, { readonly: fixed }),
        passwordField(isNew ? "Choose a password" : "Password", isNew),
        isNew && passwordHint(),
        sharedField(fixed && me.borrowed),
        out,
        el("div", { class: "actions" }, el("button", { type: "submit", class: "primary large", text: isNew ? "Create account" : "Sign in" }), !isNew && forgot(() => form.elements.email.value.trim(), out)),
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
            }, { class: "link", id: "team-switch" })
          ),
      ],
      isNew ? "Creating…" : "Signing in…",
      async (f) => {
        const typed = { name: f.name?.value, email: f.email.value, password: f.password.value, borrowed: f.borrowed.checked };
        typedEmail = typed.email;
        if (isNew) await team.signUp(typed);
        else await team.signIn(typed);
        await proceed();
      },
      out
    );
    return form;
  }
  const forgot = (address, out) =>
    button("Forgot your password?", (btn) =>
      work(btn, "Sending…", async () => {
        const to = address();
        if (!to) return flash(out, "Enter your email first.", "error");
        const how = await team.resetPassword(to);
        sent = { to, how };
        typedEmail = to;
        return draw();
      }, out), { class: "link" });
  /** What a link from an email holds, wherever it leads and whatever was copied along with it. */
  function linkIn(text) {
    try {
      const { searchParams } = new URL(String(text).match(/https?:\/\/\S+/)[0]);
      const [mode, code] = [searchParams.get("mode"), searchParams.get("oobCode")];
      return mode && code ? { mode, code } : null;
    } catch {
      return null;
    }
  }
  /** A link from an email was opened or pasted. Resolves once there is something to show. */
  async function openMail(mode, code) {
    sent = null;
    mail = { mode, code, email: "", loading: mode === "resetPassword" || mode === "signIn" };
    if (!mail.loading) return;
    try {
      mail.email = (await team.readEmailLink(code)).email;
      mail.loading = false;
    } catch (e) {
      mail = null;
      showBanner(e.kind === "offline" ? "Connect to the internet, then open the link from the email again." : e.message, "error");
    }
  }

  /** Take the next step for someone who has just signed in, if there is nothing to decide. */
  async function proceed() {
    const w = team.who();
    if (!w?.uid || !w.confirmed || team.needsCode()) return;
    if (w.link && w.name) await team.ask();
    else if (!w.link && w.closed && !own().items.length) await enter();
    plan();
  }

  /** Back from the email app, perhaps with the link opened. */
  async function noticeConfirmed() {
    if (!ctx.visible() || view() !== "confirm" || !(await team.checkConfirmed().catch(() => false))) return;
    announce("Email confirmed.");
    await proceed().catch(() => {});
  }

  // ---------- the views ----------
  const VIEWS = {
    signin: () => ({
      title: creating ? "Create your account" : "Sign in",
      body: [
        el("p", { text: creating ? "With an account, everyone at your pantry can use one inventory from their own phone. You don't need one to use the tracker on this device alone." : "Open your pantry's shared inventory on this device." }),
        accountForm(),
        el("p", { class: "switch" }, "Invited by a coordinator? ", button("Use your invite link", () => ((want = "link"), draw()), { class: "link", id: "team-want-link" })),
      ],
      more: [protection()],
    }),
    code: () => {
      const out = say();
      return {
        title: "Enter your code",
        body: [
          el("p", { text: "Your account uses two-step sign-in. Open your authenticator app and type the code for Pantry Tracker." }),
          formOf({ class: "account" }, [codeField(), out, el("div", { class: "actions" }, el("button", { type: "submit", class: "primary large", text: "Sign in" }), button("Start over", () => team.dropCode(), { class: "link" }))], "Checking…", async (f) => (await team.enterCode(f.code.value), await proceed()), out),
          details(
            "I don't have my codes any more",
            el("p", { text: "Many authenticator apps keep a copy. Sign in to the same app on your new phone, and look for Pantry Tracker there. If you kept the key from when you set it up, you can also type that in." }),
            el("p", { text: "Otherwise, call the person who runs this site. They check that it's really you and turn the codes off. Then you sign in with your password and set them up again. Another coordinator can look after the team meanwhile." })
          ),
        ],
      };
    },
    reset: () => ({
      title: "Check your email",
      body: [
        ...(sent.how === "open"
          ? [
              el("p", null, "We sent a link to ", el("strong", { text: sent.to }), ". Open it, and you can choose a new password. The email talks about signing in, because the link does that too."),
              el("p", { text: "Is the tracker on your home screen? Then don't open the link. Press and hold it, copy it, and paste it here." }),
            ]
          : [
              el("p", null, "If ", el("strong", { text: sent.to }), " has an account, a link is on its way. ", el("strong", { text: "Don't open it." }), " Press and hold it, copy it, and paste it here."),
              el("p", { text: "It leads to a page of Google's that can't set your password for the tracker." }),
            ]),
        formOf(
          {},
          [field("Paste the link from the email", { name: "link", autocomplete: "off", autocapitalize: "none", spellcheck: "false" }), say(), el("div", { class: "actions" }, el("button", { type: "submit", class: sent.how === "open" ? "" : "primary", text: "Continue" }), button("Back to signing in", () => ((sent = null), draw()), { class: "link" }))],
          "Checking…",
          async (f) => {
            const link = linkIn(f.link.value);
            if (!link) return flash($("#team-body .status"), "That isn't the link from the email. Copy the whole link and try again.", "error");
            await openMail(link.mode, link.code);
            return draw();
          }
        ),
        el("p", { class: "hint", text: `The email comes from ${SENDER}. If you don't see it in a few minutes, look in the spam folder.` }),
      ],
    }),
    link: () => ({
      title: "Join your pantry",
      body: [
        el("p", { text: "Tapping the link your coordinator sent usually opens this page ready to go. If you put the tracker on your home screen, paste the link here instead." }),
        formOf(
          {},
          [field("Paste your invite link", { name: "link", autocomplete: "off", autocapitalize: "none", spellcheck: "false" }), el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Continue" }), button("Back", () => ((want = ""), draw())))],
          "Checking…",
          async (f) => {
            creating = !team.who()?.uid;
            if (!team.openLink(f.link.value)) flash(status(), "That isn't a complete invite link. Copy the whole link and try again.", "error");
          }
        ),
      ],
    }),
    invited: () => ({
      title: "You're invited to a pantry",
      body: [
        el("p", { text: `${creating ? "Create an account" : "Sign in"} to ask to join. A coordinator approves each person, and then the inventory opens here.` }),
        accountForm(),
        button("Don't join", () => (team.dropLink(), (want = "")), { class: "link" }),
      ],
      more: [protection()],
    }),
    confirm: () => ({
      title: "Check your email",
      body: [
        el("p", null, "We sent a link to ", el("strong", { text: team.who().email }), ". Open it, then come back here."),
        el("p", { class: "hint", text: `The email comes from ${SENDER}. If you don't see it in a few minutes, look in the spam folder.` }),
        el(
          "div",
          { class: "actions" },
          button("I've opened the link", (btn) => work(btn, "Checking…", async () => {
            if (await team.checkConfirmed()) await proceed();
            else flash(status(), "Not confirmed yet. Open the link in the email, then press this again.", "error");
          }), { class: "primary", id: "team-confirmed" }),
          button("Send it again", (btn) => work(btn, "Sending…", async () => (await team.resendConfirmation(), flash(status(), "Sent. It can take a few minutes.")))),
          button("Use a different email", async () => (await team.signOut(), (creating = true), draw()), { class: "link" })
        ),
      ],
    }),
    ask: () => ({
      title: "Join this pantry",
      body: [
        el("p", { text: `Signed in as ${team.who().email}. A coordinator has to approve you before you can see anything.` }),
        formOf({ class: "account" }, [!team.who().name && nameField(), el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", id: "team-ask", text: "Ask to join" }), button("Not now", () => team.dropLink()))], "Asking…", async (f) => (await team.ask(f.name?.value), plan())),
      ],
    }),
    waiting: () => ({
      title: "Waiting for a coordinator",
      body: [
        el("p", null, "You asked to join as ", el("strong", { text: team.who().email }), ". Now read these digits to a coordinator, in person or by phone:"),
        el("p", { class: "readout", id: "team-code", role: "img", text: "One moment…" }),
        el("p", { text: "They type them in to let you in, and the inventory opens here by itself. That way they know it's you, and that nobody got in between." }),
        el(
          "div",
          { class: "actions" },
          button("Check now", (btn) => work(btn, "Checking…", async () => (await lookIn()) || flash(status(), "Not yet. This page keeps checking.")), { class: "primary", id: "team-check" }),
          button("Take back my request", (btn) => armed(btn, "Press again to take it back") && work(btn, "Taking back…", () => team.takeBack()), { class: "link" })
        ),
      ],
      more: [account()],
      after: () => (plan(), showCode()),
    }),
    open: () => {
      const n = own().items.length;
      return {
        title: "Open your pantry's inventory",
        body: [
          el("p", { text: `Signed in as ${team.who().email}.` }),
          n ? el("p", { class: "setup-tip" }, `This device already has ${plural(n, "item")} of its own. Opening the pantry replaces ${n === 1 ? "it" : "them"} with the team's inventory.`) : null,
          el(
            "div",
            { class: "actions" },
            button("Open it", (btn) => (!n || armed(btn, "Press again to replace what's here")) && work(btn, "Opening…", () => enter(btn)), { class: "primary", id: "team-open" }),
            n ? button("Save a backup first", () => ctx.backup()) : null
          ),
        ],
        more: [account()],
      };
    },
    start: () => ({
      title: "Share this inventory",
      body: [
        el("p", { text: "You're signed in, and not on a pantry's team yet. Start one here, or join with an invite link." }),
        el("div", { id: "team-begin" }, el("p", { class: "hint", text: "One moment…" })),
        el("p", { class: "switch" }, "Invited by a coordinator? ", button("Use your invite link", () => ((want = "link"), draw()), { class: "link" })),
      ],
      more: [account(), protection()],
      after: () => loadStart(),
    }),
    again: () => ({
      title: "Please sign in again",
      body: [
        el("p", { text: team.status().message || "Your sign-in on this device has ended. That happens after a month, and when your password is changed." }),
        team.who().over ? el("p", { text: "The inventory is hidden here until you type your password." }) : null,
        team.pending() ? el("p", { text: `${plural(team.pending(), "change")} on this device will be sent as soon as you do. Nothing is lost.` }) : null,
        accountForm({ fixed: true }),
        button("Sign out instead", (btn) => armed(btn, team.pending() ? `Press again to lose ${plural(team.pending(), "change")}` : "Press again to sign out") && work(btn, "Signing out…", () => team.signOut({ anyway: true })), { class: "link" }),
      ],
    }),
    on: () => {
      const { role, second } = team.who();
      const lead = role === "lead" && second;
      return {
        title: pantryName() ? `${pantryName()} team` : "Your team",
        body: [el("p", { id: "team-now", class: "teamnow" }), el("div", { class: "actions", id: "team-now-actions" })],
        more: [
          role === "lead" &&
            !second &&
            el(
              "div",
              { class: "box attention", id: "team-second-box" },
              el("h2", { text: "Coordinators need two-step sign-in" }),
              el("p", { text: "You can log food as usual. Once this is set up, you can also invite people, let them in and remove them. It asks for a code from your phone as well as your password, so a stolen password isn't enough to do any of that." }),
              secondStep()
            ),
          lead && el("div", { class: "box attention", id: "team-asked", hidden: true }),
          lead && lockBox(),
          lead && el("div", { class: "box", id: "team-invite" }, el("h2", { text: "Invite people" }), el("div", { id: "team-invite-body" }, el("p", { class: "hint", text: "Loading…" }))),
          lead &&
            el(
              "div",
              { class: "box" },
              el("h2", { text: "People" }),
              el("ul", { class: "plainlist", id: "team-people" }, el("li", { class: "hint", text: "Loading…" })),
              el("p", { class: "status", role: "status", id: "team-people-status" }),
              el("p", { id: "team-only", hidden: true, text: "You're the only coordinator. If you lose your phone, nobody else can let people in, so make someone you trust a coordinator too." }),
              el("p", { class: "hint", text: "A coordinator can let people in and remove them. Before they can, their own Team screen asks them to set up two-step sign-in." }),
              record()
            ),
          account(),
        ],
        after: lead ? () => (loadInvite(), loadPeople()) : null,
      };
    },
    // ----- links from emails. Each waits for a press, because some mail systems open every link to check it. -----
    mail: () => {
      const over = () => ((mail = null), draw());
      if (mail.loading) return { title: "One moment", body: [el("p", { text: "Checking the link from your email…" })] };
      const act = (label, doing, done) =>
        button(label, (btn) => work(btn, doing, async () => {
          await team.useEmailLink(mail.code);
          mail = null;
          toast(done);
          draw();
          await proceed();
        }), { class: "primary large", id: "team-mail" });
      if (mail.mode === "verifyEmail") {
        return { title: "Confirm your email", body: [el("p", { text: "Press the button to finish setting up your account. If you didn't make one here, close this page instead." }), el("div", { class: "actions" }, act("Confirm my email", "Confirming…", "Email confirmed.")), button("Not now", over, { class: "link" })] };
      }
      if (mail.mode === "revertSecondFactorAddition") {
        return { title: "Was this you?", body: [el("p", { text: "Two-step sign-in was just turned on for your account. If that wasn't you, someone knows your password. Turn it off here, then set a new password straight away." }), el("div", { class: "actions" }, act("It wasn't me, turn it off", "Turning off…", "Two-step sign-in is off. Now set a new password."), button("It was me", over))] };
      }
      const signsIn = mail.mode === "signIn";
      if (!signsIn && mail.mode !== "resetPassword") {
        return { title: "Undo a change to your account", body: [el("p", { text: "This link puts your sign-in back the way it was. Use it if you didn't make the change yourself." }), el("div", { class: "actions" }, act("Put it back", "Putting it back…", "Done. Now set a new password."), button("Not now", over))] };
      }
      const out = say();
      return {
        title: "Set a new password",
        body: [
          signsIn ? el("p", { text: "Type the email address that the link was sent to, and choose a new password." }) : el("p", null, "For ", el("strong", { text: mail.email }), "."),
          formOf({ class: "account" }, [
            signsIn ? emailField(team.who()?.email || typedEmail) : el("input", { type: "email", name: "email", value: mail.email, autocomplete: "username", readonly: true, hidden: true }),
            passwordField("New password", true),
            passwordHint(),
            sharedField(team.who()?.borrowed),
            out,
            el("div", { class: "actions" }, el("button", { type: "submit", class: "primary large", text: "Save and sign in" })),
          ], "Saving…", async (f) => {
            typedEmail = f.email.value;
            try {
              await team.finishReset(mail, typedEmail, f.password.value, f.borrowed.checked);
            } catch (e) {
              if (!e.saved) throw e;
              // The link has done its work, so there is nothing left to do on this page.
              over();
              return flash(status(), e.message, "error");
            }
            over();
            return proceed();
          }, out),
          el("p", { class: "hint", text: "If you share an inventory, do this on a phone or computer that was already signed in. It holds what's needed to open the pantry again. Anywhere else, a coordinator has to let you back in, so that someone who gets into your email can't get into the pantry." }),
        ],
      };
    },
  };

  function protection() {
    return el(
      "div",
      { class: "box" },
      el("h2", { text: "How it's protected" }),
      el(
        "ul",
        { class: "ticklist" },
        ...[
          "Your password never leaves this device. What Google checks is a code made from it.",
          "The inventory is locked here before it's sent. Google stores it but can't open it, and neither can the person who runs this site.",
          "Nobody joins without a coordinator's approval, and removing someone changes the lock.",
        ].map((t) => el("li", null, icon("check"), el("span", { text: t })))
      ),
      el("p", null, el("a", { href: "#security", text: "What's protected, how, and what isn't" }))
    );
  }

  // ---------- joining ----------
  async function enter(btn) {
    await team.enter((n) => btn && (btn.textContent = `Opening… ${fmtNum(n)} changes`));
    if (team.on()) toast(`This device now shows ${pantryName() || "the pantry"}'s inventory.`);
  }
  /** Digits in groups of four, which are easier to read out and to check. */
  const grouped = (s) => s.replace(/\D/g, "").slice(0, 12).replace(/(\d{4})(?=\d)/g, "$1 ");
  /** The code someone waiting reads out. It takes a moment to work out, on purpose: see vault.js. */
  async function showCode() {
    const box = $("#team-code");
    try {
      const code = await team.checkCode();
      box.textContent = code;
      box.setAttribute("aria-label", `Your code: ${code.replace(/ /g, ",").split("").join(" ")}`);
    } catch (e) {
      box.hidden = true;
      if (box.isConnected) flash(status(), e.kind ? e.message : "Your code couldn't be shown. Reload the page.", "error");
    }
  }
  /** Has a coordinator said yes yet? If so, open the inventory. */
  async function lookIn() {
    if (!(await team.checkIn())) return false;
    if (!own().items.length) await enter();
    return true;
  }

  // ---------- starting ----------
  /** What is still needed before this person can start a pantry: approval, two-step sign-in, and then their word. */
  async function loadStart() {
    const box = $("#team-begin");
    let approved;
    try {
      approved = await team.mayStart();
    } catch (e) {
      if (box.isConnected) fill(box, el("p", { class: "hint", text: whyNot(e, "start sharing") }), el("div", { class: "actions" }, button("Try again", loadStart)));
      return;
    }
    if (!box.isConnected) return;
    const { second, name, email } = team.who();
    const out = say();
    if (!approved) {
      fill(
        box,
        el("p", null, el("strong", { text: "Your email isn't approved yet." }), ` To keep strangers out, the person who runs this site approves everyone who starts a pantry. Ask them to approve ${email}, then check again.`),
        out,
        el("div", { class: "actions" }, button("Check again", (btn) => work(btn, "Checking…", async () => ((await team.mayStart()) ? loadStart() : flash(out, "Not yet.")), out), { class: "primary", id: "team-approved" }))
      );
    } else if (second) {
      const d = own();
      const things = [plural(d.items.length, "item"), plural(d.transactions.length, "history entry", "history entries"), d.bags.length ? plural(d.bags.length, "standard bag") : ""].filter(Boolean);
      fill(
        box,
        el("p", { text: d.items.length ? `Your team will get everything on this device: ${things.join(", ").replace(/, ([^,]*)$/, " and $1")}.` : "There's nothing in the inventory yet. You can share now and fill it in together." }),
        Setup.hasSample(ctx.data()) ? el("p", { class: "hint", text: "The made-up sample data is cleared first." }) : null,
        formOf({ class: "account" }, [!name && nameField(), out, el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", id: "team-start", text: "Start sharing" }))], "Starting…", async (f) => {
          await team.start(own(), f.name?.value);
          toast("Your inventory is shared. Now invite your team.");
        }, out)
      );
    }
    if (second) return;
    // It can be set up in either order, so waiting for someone's approval doesn't hold it up.
    const steps = [
      el("h3", { text: approved ? "First, set up two-step sign-in" : "Meanwhile, set up two-step sign-in" }),
      el("p", { text: "As a coordinator you decide who sees the inventory. This asks for a code from your phone as well as your password, so a stolen password isn't enough to do that." }),
      secondStep(),
    ];
    if (approved) fill(box, ...steps);
    else box.append(...steps);
  }

  // ---------- inviting ----------
  function drawInvite(i) {
    const box = $("#team-invite-body");
    if (!box) return;
    const out = say();
    if (!i.link) {
      fill(
        box,
        el("p", { text: "Make one link and send it to everyone on your team. It works for 7 days. The link only lets people ask, and you approve each one." }),
        out,
        el("div", { class: "actions" }, button("Make an invite link", (btn) => work(btn, "Making…", async () => drawInvite(await team.newInvite(page())), out), { class: "primary", id: "team-new-invite" }))
      );
      return;
    }
    const until = new Date(i.until).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    fill(
      box,
      el("p", { text: `This link works until ${until}. Whoever opens it can ask to join, and you approve each person here.` }),
      ...linkActions(i.link, `Join ${pantryName() || "our pantry"}'s inventory:`, "invite"),
      out,
      button("Cancel this link", (btn) => armed(btn, "Press again to cancel it") && work(btn, "Cancelling…", async () => (await team.cancelInvite(), drawInvite({ link: "" })), out), { class: "link" })
    );
  }
  /** Why something for coordinators couldn't be loaded. */
  function whyNot(e, what) {
    return e.kind === "offline" ? `Connect to the internet to ${what}.` : "This couldn't be loaded.";
  }
  async function loadInvite() {
    try {
      drawInvite(await team.invite(page()));
    } catch (e) {
      const box = $("#team-invite-body");
      if (box) fill(box, el("p", { class: "hint", text: whyNot(e, "invite people") }), button("Try again", loadInvite));
    }
  }

  // ---------- people ----------
  async function loadPeople() {
    const box = $("#team-people");
    if (!box) return;
    let people;
    try {
      people = await team.people();
    } catch (e) {
      box.replaceChildren(el("li", null, el("span", { class: "hint", text: whyNot(e, "see your team") }), button("Try again", loadPeople)));
      return;
    }
    if (!box.isConnected) return;
    nameless = people.some((p) => !p.name && (p.role === "lead" || p.role === "member"));
    const change = (fn, done) => (btn) =>
      armed(btn, "Press again") &&
      work(btn, "Saving…", async () => {
        await fn();
        toast(done);
        loadPeople();
      }, $("#team-people-status"));
    drawAsked(people.filter((p) => p.role === "waiting"));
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
          p.name ? el("div", { class: "meta", text: p.email }) : null,
          p.unsure ? el("div", { class: "meta warn", text: "This account's key doesn't match what your team knows, so it won't be given a new one. Talk to them, then remove them here and invite them again." }) : null
        ),
        p.me || p.role === "removed"
          ? null
          : el(
              "div",
              { class: "actions" },
              p.role === "member"
                ? button("Make coordinator", change(() => team.setRole(p.uid, "lead"), `${name} is now a coordinator.`), { class: "small" })
                : button("Make volunteer", change(() => team.setRole(p.uid, "member"), `${name} is now a volunteer.`), { class: "small" }),
              button("Remove", change(async () => (await team.remove(p.uid), loadInvite()), `${name} was removed, and the pantry has a new lock.`), { class: "small danger", "aria-label": `Remove ${name}` })
            )
      );
    };
    box.replaceChildren(...people.filter((p) => p.role !== "waiting").map(row));
    $("#team-only").hidden = people.filter((p) => p.role === "lead").length > 1 || !people.some((p) => p.role === "member");
  }
  function drawAsked(waiting) {
    const box = $("#team-asked");
    if (!box) return;
    box.hidden = !waiting.length;
    if (!waiting.length) return fill(box);
    if (!box.childNodes.length) {
      fill(box, el("h2"), el("p", { text: "Approve only people you know. Talk to each one, in person or by phone, and type the 12 digits they read out from their screen. The digits prove that this request is theirs." }), el("ul", { class: "plainlist" }), say());
    }
    const [heading, , list, out] = box.children;
    heading.textContent = `${plural(waiting.length, "person is", "people are")} asking to join`;
    // Rows stay as they are, so digits someone is typing survive when another person asks.
    const known = (p) => [...list.children].find((li) => li.dataset.who === `${p.uid} ${p.email}`);
    const rows = waiting.map((p) => known(p) || askRow(p, out));
    for (const li of [...list.children]) if (!rows.includes(li)) li.remove();
    for (const li of rows) if (!li.isConnected) list.append(li);
    return undefined;
  }
  function askRow(p, out) {
    const digits = el("input", {
      name: "digits",
      inputmode: "numeric",
      autocomplete: "off",
      placeholder: "0000 0000 0000",
      maxlength: "20",
      oninput: () => {
        // Only at the end, so the cursor doesn't jump while someone corrects a digit.
        if (digits.selectionStart === digits.value.length) digits.value = grouped(digits.value);
      },
    });
    return el(
      "li",
      { "data-who": `${p.uid} ${p.email}` },
      el("strong", { class: "alert-text", text: p.email }),
      formOf(
        { class: "digits" },
        [
          el("label", null, "The 12 digits on their screen", digits),
          el(
            "div",
            { class: "actions" },
            el("button", { type: "submit", class: "primary", text: "Approve" }),
            button("Turn away", (btn) => armed(btn, "Press again") && work(btn, "Saving…", async () => (await team.turnAway(p.uid), toast(`${p.email} was turned away.`), loadPeople()), out))
          ),
        ],
        "Approving…",
        async () => (await team.approve(p.uid, digits.value), toast(`${p.email} is in. The inventory opens on their device by itself.`), loadPeople()),
        out
      )
    );
  }
  /** Shown to coordinators after someone has left, who still has a copy of the pantry's key. */
  function lockBox() {
    const out = say();
    return el(
      "div",
      { class: "box attention", id: "team-lock", hidden: true },
      el("h2", { text: "Someone left, so change the lock" }),
      el("p", { text: "They can't get at the pantry online any more, but they still have a copy of its key. Changing it takes a moment, and nobody else on the team has to do anything." }),
      out,
      el("div", { class: "actions" }, button("Change the lock", (btn) => work(btn, "Changing…", async () => {
        // Typing the password may have done it already.
        if (team.status().stale) await team.changeLock();
        toast("The pantry has a new lock.");
      }, out), { class: "primary" }))
    );
  }

  // ---------- who was given access, and when ----------
  const DID = {
    start: (by) => `${by} started sharing`,
    ask: (by) => `${by} asked to join`,
    approve: (by, who) => `${by} approved ${who}`,
    refuse: (by, who) => `${by} turned ${who} away`,
    remove: (by, who) => `${by} removed ${who}`,
    lead: (by, who) => `${by} made ${who} a coordinator`,
    member: (by, who) => `${by} made ${who} a volunteer`,
    rekey: (by) => `${by} set a new password`,
    device: (by) => `${by} signed in on a new device`,
    leave: (by) => `${by} left the team`,
    invite: (by) => `${by} made an invite link`,
    cancel: (by) => `${by} cancelled the invite link`,
    two: (by) => `${by} turned on two-step sign-in`,
    rotate: (by) => `${by} changed the lock after someone left`,
  };
  function record() {
    const box = el("div");
    const d = el("details", { id: "team-record" }, el("summary", { text: "Who was given access, and when" }), box);
    d.addEventListener("toggle", async () => {
      if (!d.open) return;
      fill(box, el("p", { class: "hint", text: "Loading…" }));
      try {
        const entries = await team.history();
        fill(
          box,
          el("p", { class: "hint", text: "Nobody on the team can change these or take one out, not even a coordinator. They are only deleted when sharing is turned off for good." }),
          el("ul", { class: "plainlist" }, ...entries.map((e) => el("li", null, el("span", { text: (DID[e.act] || (() => e.act))(e.by, e.who) }), el("span", { class: "meta", text: new Date(e.t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }))))
        );
      } catch (e) {
        fill(box, el("p", { class: "hint", text: whyNot(e, "see this") }));
      }
    });
    return d;
  }

  // ---------- two-step sign-in ----------
  function secondStep() {
    const box = el("div");
    const out = say();
    const settled = () => {
      toast("Two-step sign-in is on.");
      startOver();
    };
    const begin = async () => {
      const s = await team.startSecond();
      return s ? steps(s) : settled(); // nothing to set up if they did it on another device, and just typed a code
    };
    const first = () => fill(box, out, el("div", { class: "actions" }, button("Set it up", (btn) => work(btn, "Starting…", begin, out), { class: "primary", id: "team-second" })));
    async function steps(s) {
      const picture = el("div", { class: "qrbox" });
      fill(
        box,
        el(
          "ol",
          { class: "steps second" },
          el("li", null, el("p", { text: "Get an authenticator app if you don't have one. The Passwords app on an iPhone, Google Authenticator and Microsoft Authenticator all work." })),
          el("li", null, el("p", null, "Add this account to it. On a phone, ", el("a", { href: s.link, text: "open it in your app" }), ". Otherwise scan this with your phone, or type the key in."), picture, el("p", null, "Key: ", el("code", { class: "setup-key", text: s.key.match(/.{1,4}/g).join(" ") })), el("p", { class: "hint", text: "Keep the key somewhere safe too, for example on paper in a locked drawer. If you lose your phone, it gets your codes back." })),
          el(
            "li",
            null,
            formOf({ class: "account" }, [codeField(), el("p", { class: "hint", text: "Google then emails you that it's on. If it was you, delete that email, because its link turns it off again." }), out, el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Turn it on" }), button("Not now", first, { class: "link" }))], "Checking…", async (f) => {
              // Google may want to see both steps once more before it counts this sign-in as one with two.
              if (!(await team.finishSecond(s.session, f.code.value))) await prove("Two-step sign-in is on. To go on here, type your password, and then the next code from your app.");
              settled();
            }, out)
          )
        )
      );
      flash(out, "");
      picture.replaceChildren(await qr(s.link, "QR code for your authenticator app").catch(() => ""));
    }
    first();
    return box;
  }

  // ---------- this person ----------
  function account() {
    const me = team.who();
    const on = team.on();
    const lead = me.role === "lead";
    const starting = view() === "start";
    const out = say();
    const leaving = async (btn, fn, doing) => {
      await work(btn, doing, fn, out);
      if (team.on() && team.pending()) {
        out.append(" ", button(`Sign out and lose ${plural(team.pending(), "change")}`, (b) => armed(b, "Press again to lose them") && team.signOut({ anyway: true }), { class: "small danger" }));
      }
    };
    const also = el("input", { type: "checkbox" });
    return el(
      "div",
      { class: "box", id: "team-you" },
      el("h2", { text: "You" }),
      el("p", null, `Signed in as ${me.email}. `, me.second ? el("span", { class: "badge new", text: "Two-step sign-in is on" }) : null, me.borrowed ? el("span", { class: "badge soon", text: "Shared computer" }) : null),
      on
        ? formOf({ class: "withbtn nameform" }, [field("Your name in the history", { name: "name", maxlength: "40", value: me.name, autocomplete: "name" }), el("button", { type: "submit", text: "Save" })], "Saving…", async (f) => (await team.rename(f.name.value), toast("Name saved.")), out)
        : null,
      details(
        "Use it on your other phone or computer",
        el("p", null, "Go to ", el("strong", { text: page().replace(/^https?:\/\/|\/$/g, "") }), " there, press Sign in, and use the same email and password.")
      ),
      details(
        "Change your password",
        el("p", { text: "Every other device you use will have to sign in again with the new one." }),
        formOf({ class: "account", id: "team-password" }, [passwordField("New password", true), passwordHint(), el("div", { class: "actions" }, el("button", { type: "submit", text: "Change password" }))], "Changing…", async (f) => {
          await team.changePassword(f.password.value);
          f.password.value = "";
          toast("Your password was changed.");
        }, out)
      ),
      me.second
        ? details(
            "Turn off two-step sign-in",
            el("p", { text: lead || starting ? "Coordinators need it, so you couldn't invite or remove people until it's on again. To move it to a new phone, turn it off and set it up again with that phone." : "Your password alone would be enough to sign in." }),
            el("div", { class: "actions" }, button("Turn it off", (btn) => armed(btn, "Press again to turn it off") && work(btn, "Turning off…", async () => (await team.dropSecond(), toast("Two-step sign-in is off."), startOver()), out)))
          )
        : lead || starting
          ? null // it is asked for higher up
          : details("Two-step sign-in", el("p", { text: "Asks for a code from your phone as well as your password." }), secondStep()),
      el(
        "details",
        { id: "team-leave" },
        el("summary", { text: on ? (lead ? "Sign out, leave, or stop sharing" : "Sign out or leave") : me.role ? "Sign out" : "Sign out, or delete your account" }),
        on && el("p", { text: "Signing out clears the inventory from this device. You stay on the team, and can sign in again any time." }),
        el("div", { class: "actions" }, button("Sign out of this device", (btn) => armed(btn, "Press again to sign out") && leaving(btn, () => team.signOut(), "Signing out…"), { id: "team-sign-out" })),
        on
          ? [
              el("p", { class: "gap", text: "Leaving takes you off the team for good, unless you're invited again." }),
              el("label", { class: "check" }, also, "Also delete my account"),
              el("div", { class: "actions" }, button("Leave the team", (btn) => armed(btn, "Press again to leave") && leaving(btn, () => team.leave(also.checked), "Leaving…"), { class: "danger", id: "team-quit" })),
              lead && el("p", { class: "gap", text: "Stopping deletes the online copy. Each person's device keeps the inventory it has and no longer hears from the others. Shared computers are cleared." }),
              lead && el("div", { class: "actions" }, button("Stop sharing for everyone", (btn) => armed(btn, "Press again to stop for everyone") && leaving(btn, () => team.stopForAll(), "Stopping…"), { class: "danger", id: "team-stop" })),
            ]
          : !me.role && el("div", { class: "actions" }, button("Delete my account", (btn) => armed(btn, "Press again to delete it") && work(btn, "Deleting…", async () => (await team.deleteAccount(), toast("Your account was deleted.")), out), { class: "danger", id: "team-delete" }))
      ),
      out
    );
  }

  // ---------- drawing ----------
  function view() {
    const w = team.who();
    if (mail) return "mail";
    if (team.needsCode() && !proving) return "code";
    const again = team.on() && (w.over || team.status().state === "signed-out");
    if (sent && (again || !w?.uid)) return "reset";
    if (team.on()) return again ? "again" : "on";
    if (!w?.uid) return w?.link ? "invited" : want === "link" ? "link" : "signin";
    if (!w.confirmed) return "confirm";
    if (w.link) return "ask";
    if (w.role) return w.role === "waiting" ? "waiting" : "open";
    return want === "link" ? "link" : "start";
  }

  function draw() {
    if (!ctx.visible()) return drawNow();
    const v = view();
    const w = team.who();
    // Most people who open an invite link are new.
    if (v === "invited" && !drawn.startsWith("invited")) creating = true;
    if (!["signin", "invited", "link", "mail"].includes(v)) creating = false;
    if (v !== "reset") sent = null;
    const key = [v, v === "mail" ? [mail.mode, mail.loading] : "", w ? [w.role, w.second, w.over] : "", ["signin", "invited"].includes(v) ? creating : ""].join();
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
    if (moved && !proving) {
      root.scrollTo(0, 0);
      $("#team-h").focus({ preventScroll: true });
    }
    return undefined;
  }
  /** Something about this person changed what the screen offers. Whoever uses a keyboard or a screen reader goes on from the top. */
  function startOver() {
    drawn = "";
    draw();
    root.scrollTo(0, 0);
    $("#team-h").focus({ preventScroll: true });
  }

  function ago(ms) {
    const min = Math.floor((Date.now() - ms) / MINUTE);
    return min < 1 ? "just now" : min < 60 ? `${plural(min, "minute")} ago` : `at ${new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  }
  /** { short, long, tone, reload } for the header and the screen. */
  function words() {
    const s = team.status();
    if (team.who().over) return { short: "Sign in", long: s.message, tone: "error" };
    const waiting = s.pending ? `${plural(s.pending, "change")} saved on this device ${s.pending === 1 ? "is" : "are"} waiting to be sent.` : "";
    switch (s.state) {
      case "offline":
        return { short: s.pending ? `Offline, ${s.pending} to send` : "Offline", long: `No connection. Keep working as usual. ${waiting || "New changes will arrive when you're back online."}`, tone: "warn" };
      case "busy":
        return { short: "Waiting", long: `The online storage is busy, so this will be tried again soon. ${waiting}`, tone: "warn" };
      case "signed-out":
        return { short: "Sign in", long: s.message, tone: "error" };
      case "update":
        return { short: "Reload", long: s.message, tone: "error", reload: true };
      case "full":
      case "problem":
        return { short: "Not syncing", long: `${s.message} ${waiting}`, tone: "error" };
      default:
    }
    if (s.asked) return { short: plural(s.asked, "request"), long: `Everyone sees the same inventory. ${plural(s.asked, "person is", "people are")} asking to join.`, tone: "warn", fine: true };
    if (s.state !== "ok") return { short: s.pending ? "Sending" : "Checking", long: s.pending ? "Sending your changes…" : "Checking for changes…", tone: "ok" };
    return { short: "Up to date", long: `Everyone sees the same inventory. Last checked ${ago(s.lastChecked)}.${s.unreadable ? ` ${plural(s.unreadable, "change")} couldn't be read and ${s.unreadable === 1 ? "was" : "were"} skipped.` : ""}`, tone: "ok" };
  }
  const SHORT = { signin: "Sign in", reset: "Sign in", link: "Sign in", invited: "Sign in", mail: "Sign in", code: "Enter code", confirm: "Confirm email", ask: "Join", waiting: "Waiting", open: "Open pantry", start: "Account" };

  function drawNow() {
    const on = team.on();
    const chip = $("#team-chip");
    chip.hidden = !team.available;
    // Once this device shares a pantry, the chip in the header leads to the same screen, so the menu entry steps aside.
    $("[data-tab=team]").hidden = on || !team.available;
    document.querySelectorAll(".alone").forEach((n) => (n.hidden = on));
    document.querySelectorAll(".together").forEach((n) => (n.hidden = !on));
    if (!team.available) return;
    const w = on ? words() : { short: SHORT[view()], tone: "" };
    if (chip.dataset.said !== w.short) {
      chip.dataset.said = w.short;
      chip.dataset.tone = w.tone;
      fill(chip, icon(on ? "team" : "user"), el("span", { text: w.short }));
      if (on) chip.setAttribute("aria-label", `Team sharing: ${w.short}`);
      else chip.removeAttribute("aria-label");
    }
    const lock = $("#team-lock");
    if (lock) lock.hidden = !team.status().stale;
    const now = $("#team-now");
    if (!now || !on) return;
    if (now.textContent !== w.long.trim()) now.textContent = w.long.trim();
    now.dataset.tone = w.fine ? "ok" : w.tone;
    fill($("#team-now-actions"), w.reload ? button("Reload", () => location.reload(), { class: "primary" }) : w.tone === "ok" || w.fine ? null : button("Try now", go));
  }

  // ---------- when to check ----------
  let timer = 0;
  let opened = Date.now(); // when the app last came to the front
  let askedAt = 0; // when a coordinator's device last looked for people asking to join
  function plan() {
    clearTimeout(timer);
    timer = 0;
    if (document.hidden) return;
    if (!team.on()) {
      if (team.who()?.role === "waiting" && ctx.visible()) timer = setTimeout(peek, 8000);
      return;
    }
    const { fails } = team.status();
    const idle = Math.min(ctx.idleFor(), Date.now() - opened);
    // Each check uses a little of the free daily allowance, so slow down when nobody is here.
    const wait = team.holding() ? 1500 : fails ? Math.min(300000, 4000 * 2 ** fails) : idle > 600000 ? 60000 : idle > 120000 ? 30000 : 12000;
    timer = setTimeout(team.holding() ? letIn : go, wait);
  }
  /** Someone waiting to be approved: look again. */
  async function peek() {
    timer = 0;
    try {
      await lookIn();
    } catch (e) {
      if (e.kind === "problem") return flash(status(), e.message, "error");
    }
    return plan();
  }
  function letIn() {
    team.release();
    plan();
  }
  async function go() {
    clearTimeout(timer);
    timer = 0;
    await team.sync();
    if (team.on() && team.who().role === "lead" && Date.now() - askedAt > (ctx.visible() ? 5000 : 2 * MINUTE)) {
      askedAt = Date.now();
      const before = team.status().asked;
      const n = await team.countAsked().catch(() => before);
      if ((n !== before || nameless) && ctx.visible() && !proving) loadPeople();
      if (n > before) announce(`${plural(n, "person is", "people are")} asking to join your pantry.`);
    }
    plan();
  }

  // ---------- shared computers ----------
  let warned = false;
  /** Sign a shared computer out once nobody is using it. `limit` is shorter just after the browser was closed. */
  async function watchIdle(limit) {
    const idle = team.unused();
    if (idle > limit) {
      const minutes = Math.round(IDLE_MS / MINUTE);
      await team
        .signOut({ why: `This is a shared computer that nobody had used for a while, so you were signed out and the inventory was cleared from it. That happens after ${minutes} minutes, or when the browser is closed.` })
        .catch(() => showBanner(`This shared computer should be signed out, but ${plural(team.pending(), "change")} can't be sent without a connection. It will sign out as soon as they are.`, "error"));
    } else if (limit === IDLE_MS && idle > limit - 2 * MINUTE && !warned) {
      warned = true;
      showBanner("Still there? This shared computer signs out in about a minute. Tap anywhere to stay signed in.", "info");
      announce("This shared computer signs out in about a minute.");
    } else if (idle < MINUTE && warned) {
      warned = false;
      $("#banner").hidden = true;
    }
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
          draw();
          if (!timer) plan();
        },
        openMail,
        /** `closed` is true when the browser was closed since this page was last used. */
        start(closed) {
          document.querySelectorAll(".team-link").forEach((n) => (n.hidden = !team.available));
          drawNow();
          if (!team.available) return;
          const back = async () => {
            if (document.hidden) return clearTimeout(timer);
            opened = Date.now();
            await watchIdle(IDLE_MS);
            if (team.on()) return go();
            await noticeConfirmed();
            return plan();
          };
          document.addEventListener("visibilitychange", back);
          root.addEventListener("online", back);
          root.addEventListener("offline", () => team.on() && go());
          setInterval(() => watchIdle(IDLE_MS), 15000);
          for (const type of ["pointerdown", "keydown"]) root.addEventListener(type, () => warned && watchIdle(IDLE_MS));
          watchIdle(closed ? 2 * MINUTE : IDLE_MS).then(async () => {
            if (team.on()) return go();
            await noticeConfirmed();
            return plan();
          });
        },
      };
    },
  };
})(window);
