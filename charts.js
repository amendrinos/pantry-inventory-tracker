/*
 * Pantry Inventory Tracker: charts.
 *
 * Small SVG charts drawn at the size of the space they are in, so the labels
 * stay readable on a phone. Each chart can be read with a mouse, a finger or
 * the keyboard, and the screens put the same numbers in a table nearby.
 */
(function (root) {
  "use strict";
  const { el, svg, fmtNum, amount } = root.PantryUI;

  /** Round numbers for an axis: [0, 50, 100, 150]. */
  function ticks(max, want) {
    if (!(max > 0)) return [0, 1];
    const raw = max / (want || 4);
    const size = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * size).find((s) => s >= raw && (s >= 1 || max < 1)) || 1);
    const out = [];
    for (let v = 0; v < max + step * 0.999; v += step) out.push(v);
    return out;
  }

  /** Draw now, and again whenever the space changes width. */
  function fluid(draw) {
    const host = el("div", { class: "viz" });
    let width = 0;
    const again = () => {
      const w = Math.floor(host.clientWidth);
      if (!w || w === width) return;
      width = w;
      draw(host, w);
    };
    if (root.ResizeObserver) new root.ResizeObserver(again).observe(host);
    requestAnimationFrame(again);
    return host;
  }

  /** One small box beside whatever is being pointed at: a title and a line per number. */
  function tip(host) {
    const box = el("div", { class: "viz-tip", hidden: true });
    host.append(box);
    return {
      show(x, y, title, rows) {
        box.replaceChildren(
          el("strong", { text: title }),
          ...rows.map((r) => el("span", { class: "viz-tip-row" }, r.cls ? el("i", { class: `key ${r.cls}` }) : null, el("b", { text: r.value }), ` ${r.name}`))
        );
        box.hidden = false;
        const w = box.offsetWidth;
        box.style.left = `${Math.max(0, Math.min(host.clientWidth - w, x - w / 2))}px`;
        box.style.top = `${Math.max(-8, y - box.offsetHeight - 10)}px`;
      },
      hide: () => (box.hidden = true),
    };
  }

  const legend = (series, unit) => el("div", { class: "legend" }, ...series.map((s) => el("span", null, el("i", { class: `key ${s.cls}` }), s.name)), unit ? el("span", { text: `in ${unit}` }) : null);

  /**
   * Columns over time, one or more per slot.
   * { slots: [{ label, title, values }], series: [{ name, cls }], unit, height, note(slot) }
   */
  function columns(o) {
    const many = o.series.length > 1;
    const chart = fluid((host, W) => {
      const H = o.height || 230;
      const all = o.slots.flatMap((s) => s.values);
      const marks = ticks(Math.max(...all, 0));
      const top = marks[marks.length - 1];
      const pad = { l: 12 + fmtNum(top).length * 7.5, r: 4, t: 10, b: 26 };
      const slotW = (W - pad.l - pad.r) / o.slots.length;
      const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
      const n = o.series.length;
      const gap = 2;
      const bar = Math.max(2, Math.min(24, (slotW * 0.72 - gap * (n - 1)) / n));
      const every = Math.ceil(46 / slotW);
      const node = svg("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": o.label });
      for (const v of marks) {
        node.append(svg("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? "grid" : "base" }));
        node.append(svg("text", { x: pad.l - 8, y: y(v) + 4, "text-anchor": "end" }, fmtNum(v)));
      }
      host.replaceChildren(node);
      const t = tip(host);
      o.slots.forEach((s, i) => {
        const x = pad.l + slotW * i;
        const from = x + (slotW - (bar * n + gap * (n - 1))) / 2;
        const rows = o.series.map((q, k) => ({ cls: many ? q.cls : "", name: o.unit ? q.name.toLowerCase() : root.PantryLogic.unitFor(s.values[k], q.name.toLowerCase()), value: o.unit ? amount(s.values[k], o.unit) : fmtNum(s.values[k]) })).concat((o.extra?.(s) || []).map((e) => ({ name: e, value: "" })));
        const say = () => t.show(x + slotW / 2, y(Math.max(...s.values)), s.title, rows);
        const g = svg("g", { class: "slot", tabindex: "0", role: "img", "aria-label": `${s.title}: ${rows.map((r) => `${r.value} ${r.name}`.trim()).join(", ")}` });
        g.append(svg("rect", { x, y: pad.t, width: slotW, height: H - pad.t - pad.b, class: "hit" }));
        s.values.forEach((v, k) => {
          const h = y(0) - y(v);
          if (h <= 0) return;
          const r = Math.min(4, bar / 2, h);
          const bx = from + k * (bar + gap);
          // Rounded where the number is, square where it stands on the line.
          g.append(svg("path", { class: `mark ${o.series[k].cls}`, d: `M${bx} ${y(0)}V${y(v) + r}Q${bx} ${y(v)} ${bx + r} ${y(v)}H${bx + bar - r}Q${bx + bar} ${y(v)} ${bx + bar} ${y(v) + r}V${y(0)}Z` }));
        });
        g.addEventListener("pointerenter", say);
        g.addEventListener("pointerdown", say);
        g.addEventListener("focus", say);
        g.addEventListener("pointerleave", t.hide);
        g.addEventListener("blur", t.hide);
        node.append(g);
        // Count from the right, so the latest one always has its label.
        if ((o.slots.length - 1 - i) % every) return;
        const edge = x + slotW / 2 + s.label.length * 3.5 > W;
        node.append(svg("text", { x: edge ? W : x + slotW / 2, y: H - 8, "text-anchor": edge ? "end" : "middle" }, s.label));
      });
    });
    return many ? el("div", null, legend(o.series, o.unit), chart) : chart;
  }

  /**
   * What happened, week by week, then what is expected with its range.
   * { past: [number|null], weeks, mid, low, high, unit, label }
   */
  function outlook(o) {
    return fluid((host, W) => {
      const H = 170;
      const n = o.past.length + o.weeks;
      const seen = o.past.filter((v) => v !== null);
      const marks = ticks(Math.max(o.high, ...seen, 1), 3);
      const top = marks[marks.length - 1];
      const pad = { l: 12 + fmtNum(top).length * 7.5, r: 4, t: 10, b: 26 };
      const slotW = (W - pad.l - pad.r) / n;
      const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - Math.max(0, v) / top);
      const mid = (i) => pad.l + slotW * (i + 0.5);
      const node = svg("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": o.label });
      for (const v of marks) {
        node.append(svg("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? "grid" : "base" }));
        node.append(svg("text", { x: pad.l - 8, y: y(v) + 4, "text-anchor": "end" }, fmtNum(v)));
      }
      const x0 = pad.l + slotW * o.past.length;
      node.append(svg("rect", { x: x0, y: y(o.high), width: slotW * o.weeks, height: Math.max(1, y(o.low) - y(o.high)), class: "band" }));
      node.append(svg("line", { x1: x0, x2: x0 + slotW * o.weeks, y1: y(o.mid), y2: y(o.mid), class: "expected" }));
      let d = "";
      let pen = "M";
      o.past.forEach((v, i) => {
        if (v === null) return (pen = "M"); // no line across a week nobody can speak for
        d += `${pen}${mid(i)} ${y(v)}`;
        pen = "L";
      });
      if (d) node.append(svg("path", { d, class: "past" }));
      o.past.forEach((v, i) => {
        if (v !== null) node.append(svg("circle", { cx: mid(i), cy: y(v), r: slotW > 14 ? 4 : 2.5, class: "dot" }));
        else node.append(svg("text", { x: mid(i), y: y(0) - 6, "text-anchor": "middle" }, "out"));
      });
      node.append(svg("text", { x: pad.l, y: H - 8 }, `${o.past.length} weeks ago`));
      node.append(svg("text", { x: W - pad.r, y: H - 8, "text-anchor": "end" }, `next ${o.weeks} weeks`));
      host.replaceChildren(node);
    });
  }

  /** A line the size of a word, the latest part in colour. */
  function spark(values) {
    const W = 96;
    const H = 28;
    const max = Math.max(...values, 1);
    const x = (i) => 3 + ((W - 6) * i) / Math.max(1, values.length - 1);
    const y = (v) => H - 3 - ((H - 6) * v) / max;
    const line = (from) => values.slice(from).map((v, i) => `${i ? "L" : "M"}${x(i + from).toFixed(1)} ${y(v).toFixed(1)}`).join("");
    const last = values.length - 1;
    return svg("svg", { class: "spark", width: W, height: H, viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" }, svg("path", { d: line(0), class: "then" }), svg("path", { d: line(Math.max(0, last - 3)), class: "now" }), svg("circle", { cx: x(last), cy: y(values[last] || 0), r: 3 }));
  }

  /** Ranked bars with the number at the end: [{ name, value, text, note, cls }]. */
  function bars(rows, o) {
    const max = o?.max || Math.max(...rows.map((r) => r.value), 1);
    return el(
      "ul",
      { class: "bars" },
      ...rows.map((r) => {
        const fill = el("i", { class: `fill ${r.cls || ""}` });
        fill.style.width = `${Math.max(0, Math.min(100, (r.value / max) * 100))}%`;
        return el("li", null, el("span", { class: "bar-name" }, r.node || r.name), el("span", { class: "bar-track" }, fill), el("span", { class: "bar-text", text: r.text }));
      })
    );
  }

  /** One whole split into parts, each named underneath: [{ name, value, cls }]. */
  function split(parts) {
    const total = parts.reduce((n, p) => n + p.value, 0) || 1;
    const shown = parts.filter((p) => p.value > 0);
    const pct = (v) => `${Math.round((v / total) * 100)}%`;
    return el(
      "div",
      { class: "split" },
      el(
        "div",
        { class: "split-bar", role: "img", "aria-label": shown.map((p) => `${p.name} ${pct(p.value)}`).join(", ") },
        ...shown.map((p) => {
          const s = el("i", { class: `fill ${p.cls}` });
          s.style.flexGrow = String(p.value);
          return s;
        })
      ),
      el("div", { class: "legend" }, ...shown.map((p) => el("span", null, el("i", { class: `key ${p.cls}` }), `${p.name} `, el("b", { text: pct(p.value) }))))
    );
  }

  root.PantryCharts = { columns, outlook, spark, bars, split, ticks };
})(window);
