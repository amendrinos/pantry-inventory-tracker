/*
 * Pantry Inventory Tracker: saving, sending and restoring a backup file.
 *
 * A backup holds everything the pantry has written down, so the window that
 * makes one asks for a password to lock it with. vault.js does the locking,
 * and storage.js knows what is in the file.
 */
(function (root) {
  "use strict";
  const S = root.PantryStorage;
  const Vault = root.PantryVault;
  const { problemWith, MIN_PASSWORD } = root.PantryAuth;
  const { $, el, fill, plural, flash, toast, armed, download, openDialog, passwordField } = root.PantryUI;
  const JSON_FILE = "application/json";

  /**
   * ctx: { now(), todayStr(), home, data(), made(), refuse(), everyone(), restore(data) }
   *   data      what goes in the file
   *   made      a backup was saved or sent
   *   refuse    why this person can't restore one here, or ""
   *   everyone  true if restoring replaces a whole team's inventory
   *   restore   replaces everything, and says whether that worked
   */
  function create(ctx) {
    const status = $("#backup-status");
    const dlg = $("#backup-dialog");
    const body = $("#backup-body");
    // Nothing that was typed stays behind.
    dlg.addEventListener("close", () => fill(body));

    /** Open the window with a form in it. `send` gets what was typed, and returns what is wrong with it, if anything. */
    function show(title, children, label, doing, send) {
      const out = el("p", { class: "status", role: "status" });
      const btn = el("button", { type: "submit", class: "primary", text: label });
      const actions = el("div", { class: "actions sheet-actions" }, btn);
      const form = el("form", { id: "backup-form", class: "account", novalidate: true }, ...children, out, actions);
      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = doing;
        flash(out, "");
        const problem = await send(form.elements.password.value).catch(() => "Something went wrong. Please try again.");
        btn.disabled = false;
        btn.textContent = label;
        if (problem) flash(out, problem, "error");
      });
      $("#backup-title").textContent = title;
      fill(body, form);
      openDialog(dlg);
      form.elements.password.focus();
      return { form, actions, out };
    }

    // ---------- making one ----------
    function finish(text) {
      dlg.close();
      ctx.made();
      flash(status, text);
      toast(text);
    }
    /** Hand the finished file over: to the downloads, or to the phone's own way of sending. */
    async function hand(text, locked, sending) {
      const name = `pantry-backup-${ctx.todayStr()}${locked ? "-locked" : ""}.json`;
      if (!sending) {
        download(name, text, JSON_FILE);
        return finish(locked ? "Backup saved to your downloads, locked with your password. Keep a copy somewhere safe, like a shared drive." : "Backup saved to your downloads. It isn't locked, so keep it somewhere private.");
      }
      const files = [new File([text], name, { type: JSON_FILE })];
      const share = async () => {
        try {
          await navigator.share({ files, title: "Pantry inventory backup" });
          finish("Backup sent.");
        } catch (e) {
          if (e.name === "NotAllowedError") return true;
          if (e.name !== "AbortError") refused(); // closing the phone's list of apps is fine
        }
        return false;
      };
      const refused = () => {
        dlg.close();
        toast("This browser couldn't share the file. Use Save a backup instead.", { tone: "error" });
      };
      // Locking takes a moment, and some phones only open their list of apps right after a press. Then it takes another one.
      if (await share()) {
        const again = async () => (await share()) && refused();
        fill(body, el("p", { text: "Your backup is ready." }), el("div", { class: "actions" }, el("button", { type: "button", class: "primary", id: "backup-send", text: "Send it", onclick: again })));
        $("#backup-send").focus();
      }
      return undefined;
    }
    /** Ask how to lock a backup, then make it. */
    function make(sending) {
      const verb = sending ? "send" : "save";
      const plain = () => hand(S.makeBackup(ctx.data(), ctx.now()), false, sending);
      const field = passwordField("Password for this file", true);
      const suggest = () => {
        const input = $("input", field);
        input.value = Vault.suggestPassword();
        if (input.type === "password") $("button", field).click(); // shown, so that it can be written down
      };
      const { form, actions } = show(
        sending ? "Send a backup" : "Save a backup",
        [
          el("p", { text: "The file holds your whole inventory, its history and the names in it. With a password, nobody else can read it." }),
          // So that a password manager doesn't mix it up with an account on this site.
          el("input", { name: "username", value: "Pantry backup file", autocomplete: "username", readonly: true, hidden: true }),
          field,
          el("p", { class: "hint" }, `At least ${MIN_PASSWORD} characters. Four or more random words work well. `, el("button", { type: "button", class: "link", id: "backup-suggest", text: "Make one for me", onclick: suggest })),
          el("p", null, el("strong", { text: "Write it down, and keep it apart from the file." }), " Without it nobody can open the backup, and nobody can reset it."),
        ],
        `Lock and ${verb}`,
        "Locking…",
        async (password) => {
          const problem = problemWith(password, "");
          if (problem) return problem;
          const text = await S.lockBackup(Vault, ctx.data(), ctx.now(), password, ctx.home);
          if (form.isConnected) await hand(text, true, sending); // unless the window was closed meanwhile
          return "";
        }
      );
      actions.append(
        el("button", { type: "button", id: "backup-plain", text: `${sending ? "Send" : "Save"} without a password`, onclick: (ev) => armed(ev.currentTarget, "Press again: anyone with the file can read it") && plain() })
      );
    }

    // ---------- restoring one ----------
    /** Say what is in the file. Restoring replaces everything, so it takes a second, explicit press. */
    function offer(name, r) {
      flash(
        status,
        `"${name}" has ${plural(r.data.items.length, "item")} and ${plural(r.data.transactions.length, "history entry", "history entries")}. Restoring replaces everything ${ctx.everyone() ? "for your whole team" : "in this browser"}.`
      );
      $("#confirm-restore")?.remove();
      setTimeout(() => $("#confirm-restore")?.remove(), 120000);
      const go = () => {
        if (ctx.restore(r.data)) flash(status, `Restored ${plural(r.data.items.length, "item")}.${r.warnings.length ? " " + r.warnings.join("; ") : ""}`);
      };
      status.append(" ", el("button", { type: "button", class: "primary small", id: "confirm-restore", text: "Replace my data", onclick: go }));
    }
    function unlock(name, locked) {
      const when = new Date(locked.at).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" });
      show(
        "Open a locked backup",
        [
          el("p", { text: `"${name}" was saved on ${when}, and is locked with a password.` }),
          el("input", { name: "username", value: "Pantry backup file", autocomplete: "username", readonly: true, hidden: true }),
          passwordField("Its password", false),
        ],
        "Open it",
        "Opening…",
        async (password) => {
          const r = await S.openBackup(Vault, locked, password);
          if (r.error) return r.error;
          if (dlg.open) {
            dlg.close();
            offer(name, r);
          }
          return "";
        }
      );
    }
    async function restore(file) {
      const r = file.size > S.MAX_BACKUP_BYTES ? S.readBackup(null) : S.readBackup(await file.text());
      const problem = r.error || ctx.refuse();
      if (problem) flash(status, problem, "error");
      else if (r.locked) unlock(file.name, r.locked);
      else offer(file.name, r);
    }

    $("#export-backup").addEventListener("click", () => make(false));
    $("#share-backup").addEventListener("click", () => make(true));
    // Phones can hand the file straight to Messages, Mail, AirDrop or Files.
    try {
      $("#share-backup").hidden = !navigator.canShare?.({ files: [new File(["{}"], "pantry-backup.json", { type: JSON_FILE })] });
    } catch {
      // no file sharing here; saving does the job
    }
    $("#import-backup").addEventListener("change", (ev) => {
      const [file] = ev.target.files;
      if (file) restore(file);
      ev.target.value = "";
    });
    return { save: () => make(false) };
  }

  root.PantryBackupScreen = { create };
})(window);
