/* Shared behaviour for the AMRC / AMRC-CLIP project pages.
   No dependencies. Exposes window.Site with:
     Site.lineChart(el, cfg)     SVG line chart with crosshair tooltip and an optional playhead
     Site.videoGroup(el, opts)   synchronized <video>s with one control bar, live counters, linked charts,
                                 and opts.onFrame(i) for anything else that follows the frames
     Site.compare(el)            before/after slider
     Site.stepper(el, opts)      tabbed image stepper
     Site.bars(el, rows, opts)   horizontal bar chart (HTML)
     Site.seg(el, onChange)      segmented control (also used for chart tabs)
   and, on load, the copy button of the BibTeX box and the sticky section bar.
*/
(function () {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ------------------------------------------------------------------ helpers
  function $(sel, root) { return typeof sel === "string" ? (root || document).querySelector(sel) : sel; }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, parent, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function trimZeros(s) { return s.indexOf(".") >= 0 && s.indexOf("e") < 0 ? s.replace(/0+$/, "").replace(/\.$/, "") : s; }
  function fmtInt(v) { return Math.round(v).toLocaleString("en-US"); }
  function fmtSmart(v) {
    if (v === null || v === undefined || isNaN(v)) return "–";
    var a = Math.abs(v);
    if (a >= 1000) return fmtInt(v);
    if (a === 0) return "0";
    if (a >= 100) return trimZeros(v.toFixed(1));
    if (a >= 1) return trimZeros(v.toFixed(3));
    return trimZeros(v.toPrecision(3));
  }
  function fmtSI(v) {
    var a = Math.abs(v);
    if (a >= 1e6) return trimZeros((v / 1e6).toFixed(a >= 1e7 ? 0 : 1)) + "M";
    if (a >= 1e3) return trimZeros((v / 1e3).toFixed(a >= 1e4 ? 0 : 1)) + "k";
    return trimZeros(String(+v.toPrecision(3)));
  }
  function niceStep(range, count) {
    var raw = range / Math.max(1, count);
    var p = Math.pow(10, Math.floor(Math.log10(raw)));
    var f = raw / p;
    var n = f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10;
    return n * p;
  }
  function linTicks(a, b, count) {
    var step = niceStep(b - a, count);
    var t = [], start = Math.ceil(a / step - 1e-9) * step;
    for (var v = start; v <= b + step * 1e-9; v += step) t.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return { ticks: t, step: step };
  }
  function logTicks(a, b) {
    var t = [], k0 = Math.floor(Math.log10(a)), k1 = Math.ceil(Math.log10(b));
    var dense = k1 - k0 <= 2;
    for (var k = k0; k <= k1; k++) {
      [1, 2, 5].forEach(function (m) {
        var v = m * Math.pow(10, k);
        if (v >= a * 0.999 && v <= b * 1.001 && (m === 1 || dense)) t.push(v);
      });
    }
    return t;
  }
  function decimalsFor(step) { return Math.max(0, -Math.floor(Math.log10(step) + 1e-9)); }
  function extent(series, key, log) {
    var lo = Infinity, hi = -Infinity;
    series.forEach(function (s) {
      (s[key] || []).forEach(function (v) {
        if (v === null || isNaN(v) || (log && v <= 0)) return;
        if (v < lo) lo = v; if (v > hi) hi = v;
      });
    });
    return [lo, hi];
  }
  function nearestIndex(xs, x) {
    // xs sorted ascending
    var lo = 0, hi = xs.length - 1;
    if (hi < 0) return -1;
    if (x <= xs[0]) return 0;
    if (x >= xs[hi]) return hi;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
    return x - xs[lo] < xs[hi] - x ? lo : hi;
  }
  function interpAt(xs, ys, x) {
    var n = xs.length;
    if (!n) return null;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
    var t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
    return ys[lo] + t * (ys[hi] - ys[lo]);
  }
  function onVisible(node, cb, threshold) {
    if (!("IntersectionObserver" in window)) { cb(true); return; }
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { cb(e.isIntersecting, e); }); },
      { threshold: threshold === undefined ? 0.25 : threshold });
    io.observe(node);
    return io;
  }

  // ------------------------------------------------------------------ line chart
  function LineChart(root, cfg) {
    this.root = $(root);
    this.cfg = cfg;
    this.ph = null;
    this.marks = cfg.markers || [];
    this.root.classList.add("chart");
    if (cfg.title) h("div", "ct", this.root, cfg.title);
    if (cfg.subtitle) h("div", "cs", this.root, cfg.subtitle);
    if (cfg.legend !== false) this.legendEl = h("div", "legend", this.root);
    this.svg = el("svg", { role: "img", "aria-label": cfg.aria || cfg.title || "chart" }, this.root);
    this.tip = h("div", "tip", this.root);
    this._w = 0;
    this.buildLegend();
    var self = this;
    if ("ResizeObserver" in window) {
      new ResizeObserver(function () { var w = self.innerWidth(); if (w && Math.abs(w - self._w) > 1) self.render(); }).observe(this.root);
    } else {
      window.addEventListener("resize", function () { self.render(); });
    }
    this.render();
  }
  LineChart.prototype.buildLegend = function () {
    if (!this.legendEl) return;
    this.legendEl.innerHTML = "";
    var self = this;
    this.cfg.series.forEach(function (s) {
      if (s.legend === false) return;
      var sp = h("span", null, self.legendEl);
      var i = h("i", s.ref ? "band" : s.dash ? "dash" : null, sp);
      if (!s.ref) i.style.color = s.color;
      if (s.ref && s.color) { i.style.background = s.color; i.style.opacity = Math.min(1, 1.6 * (s.opacity || 0.2)); }
      sp.appendChild(document.createTextNode(s.legendName || s.name));
    });
    (this.cfg.legendExtra || []).forEach(function (x) { h("span", null, self.legendEl, x); });
  };
  LineChart.prototype.update = function (patch) {
    for (var k in patch) this.cfg[k] = patch[k];
    if (patch.series) this.buildLegend();
    if (patch.markers) this.marks = patch.markers;
    this.render();
  };
  // drawing width: the chart's content box (the card around it has padding)
  LineChart.prototype.innerWidth = function () {
    var cs = window.getComputedStyle(this.root);
    return this.root.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  };
  LineChart.prototype.render = function () {
    var cfg = this.cfg, svg = this.svg, self = this;
    var W = Math.floor(this.innerWidth());
    if (!W || W < 0) return;
    this._w = W;
    var H = cfg.height || 250;
    var m = { l: cfg.ml || 56, r: cfg.mr || 14, t: cfg.mt || 14, b: cfg.mb || 42 };
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var xc = cfg.x || {}, yc = cfg.y || {};
    var ex = extent(cfg.series, "x", xc.log), ey = extent(cfg.series, "y", yc.log);
    var x0 = xc.min !== undefined ? xc.min : ex[0], x1 = xc.max !== undefined ? xc.max : ex[1];
    var y0 = yc.min !== undefined ? yc.min : ey[0], y1 = yc.max !== undefined ? yc.max : ey[1];
    if (!yc.log && yc.min === undefined && y0 > 0 && y0 < 0.35 * y1) y0 = 0;
    if (!yc.log && yc.max === undefined) { var lt = linTicks(y0, y1, yc.ticks || 5); y1 = Math.ceil(y1 / lt.step - 1e-9) * lt.step; }
    if (y1 === y0) { y1 = y0 + 1; }
    var lx = xc.log ? Math.log10 : function (v) { return v; };
    var ly = yc.log ? Math.log10 : function (v) { return v; };
    var X = function (v) { return m.l + (lx(v) - lx(x0)) / (lx(x1) - lx(x0)) * pw; };
    var Y = function (v) { return m.t + ph - (ly(v) - ly(y0)) / (ly(y1) - ly(y0)) * ph; };
    var Xinv = function (px) { var f = (px - m.l) / pw; var v = lx(x0) + f * (lx(x1) - lx(x0)); return xc.log ? Math.pow(10, v) : v; };
    this.X = X; this.Y = Y; this.m = m; this.pw = pw; this.phh = ph; this.H = H;
    this.dom = { x0: x0, x1: x1, y0: y0, y1: y1 };

    // grid + ticks
    var g = el("g", { class: "grid" }, svg);
    var yt = yc.log ? logTicks(y0, y1) : linTicks(y0, y1, yc.ticks || 5).ticks;
    var ystep = yc.log ? null : linTicks(y0, y1, yc.ticks || 5).step;
    var yfmt = yc.fmt || (yc.log ? fmtSI : function (v) { return v.toFixed(decimalsFor(ystep)); });
    yt.forEach(function (v) {
      var y = Y(v);
      el("line", { x1: m.l, x2: m.l + pw, y1: y, y2: y }, g);
      var t = el("text", { x: m.l - 8, y: y + 4, "text-anchor": "end" }, svg);
      t.textContent = yfmt(v);
    });
    var xtObj = xc.log ? { ticks: logTicks(x0, x1) } : linTicks(x0, x1, xc.ticks || Math.max(3, Math.round(pw / 90)));
    var xfmt = xc.fmt || function (v) { return v.toFixed(decimalsFor(xtObj.step)); };
    xtObj.ticks.forEach(function (v) {
      var x = X(v);
      el("line", { class: "tick", x1: x, x2: x, y1: m.t + ph, y2: m.t + ph + 5 }, svg);
      var t = el("text", { x: x, y: m.t + ph + 19, "text-anchor": "middle" }, svg);
      t.textContent = xfmt(v);
    });
    el("line", { class: "baseline", x1: m.l, x2: m.l + pw, y1: m.t + ph + 0.5, y2: m.t + ph + 0.5 }, svg);
    if (xc.label) {
      var xt = el("text", { class: "axis-title", x: m.l + pw / 2, y: H - 4, "text-anchor": "middle" }, svg);
      xt.innerHTML = xc.label;
    }
    if (yc.label) {
      var ytt = el("text", { class: "axis-title", x: 12 - m.l + m.l, y: m.t + ph / 2, "text-anchor": "middle",
        transform: "rotate(-90 " + 13 + " " + (m.t + ph / 2) + ")" }, svg);
      ytt.innerHTML = yc.label;
    }

    // clip
    var id = "c" + Math.random().toString(36).slice(2, 8);
    var defs = el("defs", null, svg);
    var cp = el("clipPath", { id: id }, defs);
    el("rect", { x: m.l, y: m.t - 2, width: pw, height: ph + 4 }, cp);
    var plot = el("g", { "clip-path": "url(#" + id + ")" }, svg);

    // horizontal reference lines
    (cfg.hlines || []).forEach(function (hl) {
      var y = Y(hl.y);
      el("line", { class: "hline", x1: m.l, x2: m.l + pw, y1: y, y2: y }, plot);
      if (hl.label) {
        var t = el("text", { class: "hlabel", x: hl.left ? m.l + 6 : m.l + pw - 6, y: y + (hl.below ? 15 : -6),
          "text-anchor": hl.left ? "start" : "end" }, svg);
        t.innerHTML = hl.label;
      }
    });
    // vertical bands / lines
    (cfg.vbands || []).forEach(function (b) {
      el("rect", { x: X(b.from), y: m.t, width: Math.max(1, X(b.to) - X(b.from)), height: ph, fill: b.color || "#f1f3f6" }, plot);
      if (b.label) {
        var t = el("text", { x: (X(b.from) + X(b.to)) / 2, y: m.t + 13, "text-anchor": "middle", class: "hlabel" }, svg);
        t.textContent = b.label;
      }
    });

    // series
    var order = cfg.series.slice().sort(function (a, b) { return (b.ref ? 1 : 0) - (a.ref ? 1 : 0); });
    order.forEach(function (s) {
      var d = "", pen = false;
      for (var i = 0; i < s.x.length; i++) {
        var xv = s.x[i], yv = s.y[i];
        if (yv === null || yv === undefined || isNaN(yv) || (yc.log && yv <= 0) || (xc.log && xv <= 0)) { pen = false; continue; }
        d += (pen ? "L" : "M") + X(xv).toFixed(1) + "," + Y(yv).toFixed(1);
        pen = true;
      }
      var attrs = { d: d, fill: "none", "stroke-linejoin": "round", "stroke-linecap": "round" };
      if (s.ref) {
        attrs.stroke = s.color || "#121417"; attrs["stroke-opacity"] = s.opacity || 0.18; attrs["stroke-width"] = s.width || 6;
      } else {
        attrs.stroke = s.color; attrs["stroke-width"] = s.width || 2;
        if (s.dash) attrs["stroke-dasharray"] = s.dash;
        if (s.opacity) attrs["stroke-opacity"] = s.opacity;
      }
      el("path", attrs, plot);
      if (s.step) {
        // optional dots at data points
      }
    });
    // arrows along a series (direction of time). {series, from, to}: the arrow sits ON the drawn
    // polyline, halfway along its screen length between points from and to, pointing along the
    // segment it lands on (so it never cuts a corner). {series, index, span} is the older chord form.
    (cfg.arrows || []).forEach(function (a) {
      var s = cfg.series[a.series];
      var cx, cy, ang;
      if (a.from !== undefined) {
        var pts = [];
        for (var k = a.from; k <= Math.min(a.to, s.x.length - 1); k++) pts.push([X(s.x[k]), Y(s.y[k])]);
        var lens = [], total = 0;
        for (var q = 1; q < pts.length; q++) {
          var l = Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]);
          lens.push(l); total += l;
        }
        if (!total) return;
        var half = total / 2, acc = 0, q2 = 0;
        while (q2 < lens.length - 1 && acc + lens[q2] < half) { acc += lens[q2]; q2++; }
        var f = lens[q2] ? (half - acc) / lens[q2] : 0;
        var A = pts[q2], B = pts[q2 + 1];
        cx = A[0] + f * (B[0] - A[0]); cy = A[1] + f * (B[1] - A[1]);
        ang = Math.atan2(B[1] - A[1], B[0] - A[0]);
      } else {
        var i = a.index, j = Math.min(s.x.length - 1, i + (a.span || 1));
        var x1 = X(s.x[i]), y1 = Y(s.y[i]), x2 = X(s.x[j]), y2 = Y(s.y[j]);
        ang = Math.atan2(y2 - y1, x2 - x1);
        cx = (x1 + x2) / 2; cy = (y1 + y2) / 2;
      }
      var L = 7;
      var p = [[cx + L * Math.cos(ang), cy + L * Math.sin(ang)],
               [cx + L * Math.cos(ang + 2.55), cy + L * Math.sin(ang + 2.55)],
               [cx + L * Math.cos(ang - 2.55), cy + L * Math.sin(ang - 2.55)]];
      el("path", { d: "M" + p[0] + "L" + p[1] + "L" + p[2] + "Z", fill: s.color, stroke: "#fff", "stroke-width": 1.25,
        "stroke-linejoin": "round" }, svg);
    });
    // direct labels
    cfg.series.forEach(function (s) {
      if (!s.dlabel) return;
      var i = s.dlabel.at === "start" ? 0 : s.dlabel.at === undefined || s.dlabel.at === "end" ? s.x.length - 1 : s.dlabel.at;
      var t = el("text", { class: "dlabel", x: X(s.x[i]) + (s.dlabel.dx || 0), y: Y(s.y[i]) + (s.dlabel.dy || 0),
        "text-anchor": s.dlabel.anchor || "end", fill: "#1d2127" }, svg);
      t.textContent = s.dlabel.text;
    });

    // static markers
    this.mkG = el("g", { class: "mk" }, svg);
    this.drawMarkers();

    // playhead layer
    this.phG = el("g", { class: "ph", style: "display:none" }, svg);
    el("line", { y1: m.t, y2: m.t + ph }, this.phG);
    this.phDots = el("g", null, this.phG);
    var pill = el("g", null, this.phG);
    el("rect", { rx: 3, ry: 3, height: 16, y: m.t - 15 }, pill);
    el("text", { y: m.t - 3.5, "text-anchor": "middle" }, pill);
    this.phPill = pill;

    // hover layer
    if (cfg.hover !== false) {
      this.xh = el("g", { class: "xh", style: "display:none" }, svg);
      el("line", { y1: m.t, y2: m.t + ph }, this.xh);
      this.xhDots = el("g", null, this.xh);
      var ov = el("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent", style: "cursor:crosshair" }, svg);
      ov.addEventListener("pointermove", function (ev) { self._hov = { clientX: ev.clientX, clientY: ev.clientY }; self.hover(ev); });
      ov.addEventListener("pointerleave", function () { self._hov = null; self.unhover(); });
      ov.addEventListener("pointerdown", function (ev) { self._hov = { clientX: ev.clientX, clientY: ev.clientY }; self.hover(ev); });
    }
    if (this.ph !== null) this.setPlayhead(this.ph);
    // a chart redrawn under the pointer (one animated with a video) keeps its tooltip
    if (this._hov && cfg.hover !== false) this.hover(this._hov);
  };
  LineChart.prototype.drawMarkers = function () {
    var g = this.mkG, X = this.X, Y = this.Y;
    if (!g) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    this.marks.forEach(function (mk) {
      var x = X(mk.x), y = Y(mk.y), active = mk.active;
      el("circle", { cx: x, cy: y, r: active ? 6 : 4.5, fill: active ? "#121417" : "#fff", stroke: mk.color || "#121417", "stroke-width": 1.75 }, g);
      if (mk.text) {
        var t = el("text", { x: x + (mk.dx === undefined ? 0 : mk.dx), y: y + (mk.dy === undefined ? -11 : mk.dy), "text-anchor": mk.anchor || "middle" }, g);
        t.textContent = mk.text;
      }
    });
  };
  LineChart.prototype.setMarkers = function (marks) { this.marks = marks; this.drawMarkers(); };
  LineChart.prototype.setPlayhead = function (x) {
    this.ph = x;
    if (!this.phG || x === null || x === undefined) return;
    var cfg = this.cfg, X = this.X, Y = this.Y, d = this.dom;
    var xx = clamp(x, d.x0, d.x1);
    var px = X(xx);
    this.phG.style.display = "";
    var line = this.phG.querySelector("line");
    line.setAttribute("x1", px); line.setAttribute("x2", px);
    var dots = this.phDots;
    while (dots.firstChild) dots.removeChild(dots.firstChild);
    cfg.series.forEach(function (s) {
      if (s.ph === false || s.ref) return;
      if (s.x.length === 0 || xx < s.x[0] || xx > s.x[s.x.length - 1] + 1e-12) return;
      var yv = interpAt(s.x, s.y, xx);
      if (yv === null || isNaN(yv) || (cfg.y && cfg.y.log && yv <= 0)) return;
      el("circle", { cx: px, cy: Y(clamp(yv, d.y0, d.y1)), r: 3.6, fill: s.color, stroke: "#fff", "stroke-width": 1.75 }, dots);
    });
    var txt = this.phPill.querySelector("text");
    txt.textContent = (cfg.x && cfg.x.phFmt) ? cfg.x.phFmt(x) : fmtSmart(x);
    var w = 0;
    try { w = txt.getComputedTextLength(); } catch (e) { w = 40; }
    var rect = this.phPill.querySelector("rect");
    var pxc = clamp(px, this.m.l + w / 2 + 6, this.m.l + this.pw - w / 2 - 6);
    rect.setAttribute("x", pxc - w / 2 - 6); rect.setAttribute("width", w + 12);
    txt.setAttribute("x", pxc);
  };
  LineChart.prototype.hover = function (ev) {
    var cfg = this.cfg, X = this.X, Y = this.Y, d = this.dom, self = this;
    var r = this.svg.getBoundingClientRect();
    var mx = (ev.clientX - r.left) * (this._w / r.width), my = (ev.clientY - r.top) * (this.H / r.height);
    var rows = [], hx = null;
    var dots = this.xhDots;
    while (dots.firstChild) dots.removeChild(dots.firstChild);
    if (cfg.hover === "nearest") {
      var best = null;
      cfg.series.forEach(function (s) {
        if (s.hover === false) return;
        for (var i = 0; i < s.x.length; i++) {
          if (s.y[i] === null || (cfg.y.log && s.y[i] <= 0)) continue;
          var dx = X(s.x[i]) - mx, dy = Y(s.y[i]) - my, dd = dx * dx + dy * dy;
          if (!best || dd < best.dd) best = { dd: dd, s: s, i: i };
        }
      });
      if (!best || best.dd > 50 * 50) { this.unhover(); return; }
      hx = X(best.s.x[best.i]);
      el("circle", { cx: hx, cy: Y(best.s.y[best.i]), r: 4.2, fill: best.s.color || "#121417", stroke: "#fff", "stroke-width": 1.75 }, dots);
      rows.push({ s: best.s, v: best.s.y[best.i] });
      var head = (cfg.tipX || fmtSmart)(best.s.x[best.i]);
      this.showTip(head, rows, hx, Y(best.s.y[best.i]));
      this.xh.style.display = "";
      this.xh.querySelector("line").setAttribute("x1", hx);
      this.xh.querySelector("line").setAttribute("x2", hx);
      return;
    }
    var xv = (function () { var f = (mx - self.m.l) / self.pw; var lx0 = cfg.x && cfg.x.log ? Math.log10(d.x0) : d.x0, lx1 = cfg.x && cfg.x.log ? Math.log10(d.x1) : d.x1; var v = lx0 + f * (lx1 - lx0); return cfg.x && cfg.x.log ? Math.pow(10, v) : v; })();
    // snap to the nearest sample of the first hoverable series
    var prim = cfg.series.filter(function (s) { return s.hover !== false; })[0];
    if (prim) { var pi = nearestIndex(prim.x, xv); if (pi >= 0) xv = prim.x[pi]; }
    hx = X(xv);
    cfg.series.forEach(function (s) {
      if (s.hover === false || !s.x.length) return;
      if (xv < s.x[0] - 1e-12 || xv > s.x[s.x.length - 1] + 1e-12) return;
      var i = nearestIndex(s.x, xv);
      var yv = s.y[i];
      if (yv === null || yv === undefined || isNaN(yv)) return;
      rows.push({ s: s, v: yv });
      if (!(cfg.y && cfg.y.log && yv <= 0))
        el("circle", { cx: X(s.x[i]), cy: Y(clamp(yv, d.y0, d.y1)), r: 3.5, fill: s.ref ? (s.color || "#5b626c") : s.color, stroke: "#fff", "stroke-width": 1.75 }, dots);
    });
    this.xh.style.display = "";
    this.xh.querySelector("line").setAttribute("x1", hx);
    this.xh.querySelector("line").setAttribute("x2", hx);
    this.showTip((cfg.tipX || fmtSmart)(xv), rows, hx, my);
  };
  LineChart.prototype.showTip = function (head, rows, px, py) {
    var cfg = this.cfg, tip = this.tip;
    var fy = cfg.tipY || fmtSmart;
    var html = '<div class="th">' + head + "</div>";
    rows.forEach(function (r) {
      var c = r.s.ref ? (r.s.color || "rgba(29,33,39,0.35)") : r.s.color;
      html += '<div class="tr"><i style="background:' + c + '"></i>' + r.s.name + "<b>" + fy(r.v, r.s) + "</b></div>";
    });
    tip.innerHTML = html;
    tip.style.opacity = 1;
    var rr = this.root.getBoundingClientRect(), sr = this.svg.getBoundingClientRect();
    var scale = sr.width / this._w;
    var left = sr.left - rr.left + px * scale + 14, top = sr.top - rr.top + py * scale - 10;
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    if (left + tw > rr.width) left = sr.left - rr.left + px * scale - tw - 14;
    top = clamp(top - th / 2, 0, Math.max(0, rr.height - th));
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  };
  LineChart.prototype.unhover = function () {
    if (this.xh) this.xh.style.display = "none";
    this.tip.style.opacity = 0;
  };

  // ------------------------------------------------------------------ video group
  var ICON_PLAY = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>';
  var ICON_PAUSE = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="0.8"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="0.8"/></svg>';

  function VideoGroup(root, opts) {
    this.root = $(root);
    this.opts = opts || {};
    this.meta = opts.meta;
    this.videos = $all("video", this.root);
    this.master = this.videos[0];
    this.n = this.meta.n; this.sps = this.meta.sps;
    this.idx = -1;
    this.userPaused = false;
    this.links = opts.charts || [];
    this.counters = opts.counters || [];
    var self = this;
    this.videos.forEach(function (v) {
      v.muted = true; v.playsInline = true; v.loop = true;
      v.setAttribute("muted", ""); v.setAttribute("playsinline", ""); v.setAttribute("loop", "");
      if (!v.getAttribute("preload")) v.setAttribute("preload", "auto");
    });
    // control bar
    var ctrl = $(".vctrl", this.root) || h("div", "vctrl", this.root);
    ctrl.innerHTML = "";
    this.btn = h("button", "play", ctrl, ICON_PLAY);
    this.btn.type = "button";
    this.btn.setAttribute("aria-label", "Play");
    this.range = h("input", null, ctrl);
    this.range.type = "range"; this.range.min = 0; this.range.max = this.n - 1; this.range.step = 1; this.range.value = 0;
    this.range.setAttribute("aria-label", "Frame");
    this.time = h("span", "vtime", ctrl);
    if (opts.speed) {
      var sp = h("div", "speed", ctrl);
      [0.5, 1, 2].forEach(function (r) {
        var b = h("button", null, sp, r + "×");
        b.type = "button";
        b.setAttribute("aria-pressed", r === 1 ? "true" : "false");
        b.setAttribute("aria-label", "Playback speed " + r);
        b.addEventListener("click", function () {
          $all("button", sp).forEach(function (x) { x.setAttribute("aria-pressed", "false"); });
          b.setAttribute("aria-pressed", "true");
          self.videos.forEach(function (v) { v.playbackRate = r; });
        });
      });
    }
    this.btn.addEventListener("click", function () {
      self.touched = true;
      if (self.master.paused) { self.userPaused = false; self.play(); } else { self.userPaused = true; self.pause(); }
    });
    this.range.addEventListener("input", function () {
      self.touched = true;
      self.userPaused = true;
      self.pause();
      self.seekFrame(+self.range.value);
    });
    this.videos.forEach(function (v) {
      v.addEventListener("click", function () { self.btn.click(); });
      v.style.cursor = "pointer";
    });
    // Without autoplay, show the last frame (the poster) with matching counters and playheads.
    this.startAtEnd = reduceMotion || opts.autoplay === false;
    this.touched = false;
    var toEnd = function () { if (self.startAtEnd && !self.touched) self.seekFrame(self.n - 1); else self.tick(true); };
    this.master.addEventListener("seeked", function () { self.tick(true); });
    this.master.addEventListener("loadedmetadata", toEnd);
    this.update(this.startAtEnd ? this.n - 1 : 0);
    if (this.master.readyState >= 1) toEnd();
    // autoplay while on screen
    if (!reduceMotion && opts.autoplay !== false) {
      onVisible(this.root, function (vis) {
        if (vis && !self.userPaused) self.play(); else if (!vis) self.pause();
      }, 0.2);
    }
    this.loop();
  }
  VideoGroup.prototype.play = function () {
    var self = this;
    this.videos.forEach(function (v) {
      if (v !== self.master) v.currentTime = self.master.currentTime;
      var p = v.play();
      if (p && p.catch) p.catch(function () {});
    });
    this.btn.innerHTML = ICON_PAUSE;
    this.btn.setAttribute("aria-label", "Pause");
  };
  VideoGroup.prototype.pause = function () {
    this.videos.forEach(function (v) { v.pause(); });
    this.btn.innerHTML = ICON_PLAY;
    this.btn.setAttribute("aria-label", "Play");
  };
  VideoGroup.prototype.seekFrame = function (i) {
    var t = (i + 0.5) / this.sps;
    this.videos.forEach(function (v) { try { v.currentTime = t; } catch (e) {} });
    this.update(i);
  };
  VideoGroup.prototype.frameAt = function (t) { return clamp(Math.floor(t * this.sps + 1e-6), 0, this.n - 1); };
  VideoGroup.prototype.tick = function (force) {
    var t = this.master.currentTime;
    var i = this.frameAt(t);
    if (force || i !== this.idx) this.update(i);
    if (!this.master.paused) {
      var self = this;
      this.videos.forEach(function (v) {
        if (v === self.master) return;
        if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
        if (Math.abs(v.currentTime - t) > 0.08) v.currentTime = t;
      });
    }
  };
  VideoGroup.prototype.loop = function () {
    var self = this;
    function f() { if (!self.master.paused) self.tick(false); requestAnimationFrame(f); }
    requestAnimationFrame(f);
  };
  VideoGroup.prototype.update = function (i) {
    this.idx = i;
    this.range.value = i;
    this.range.style.setProperty("--p", (100 * i / Math.max(1, this.n - 1)) + "%");
    if (this.opts.label) this.time.innerHTML = this.opts.label(i, this.meta);
    this.counters.forEach(function (c) {
      var node = $(c.el);
      if (!node) return;
      var arr = c.meta[c.key];
      var v = arr[Math.min(i, arr.length - 1)];
      node.innerHTML = c.fmt ? c.fmt(v, i) : fmtInt(v);
    });
    this.links.forEach(function (lk) {
      var x = typeof lk.x === "function" ? lk.x(i) : lk.x[Math.min(i, lk.x.length - 1)];
      lk.chart.setPlayhead(x);
    });
    if (this.opts.onFrame) this.opts.onFrame(i, this.meta);
  };

  // ------------------------------------------------------------------ compare slider
  function Compare(root) {
    root = $(root);
    var pos = +(root.getAttribute("data-start") || 50);
    root.tabIndex = 0;
    root.setAttribute("role", "slider");
    root.setAttribute("aria-valuemin", "0");
    root.setAttribute("aria-valuemax", "100");
    root.setAttribute("aria-label", root.getAttribute("data-label") || "Comparison slider");
    function set(p) {
      pos = clamp(p, 0, 100);
      root.style.setProperty("--cut", pos + "%");
      root.setAttribute("aria-valuenow", Math.round(pos));
    }
    set(pos);
    var drag = false;
    function at(ev) { var r = root.getBoundingClientRect(); set(100 * (ev.clientX - r.left) / r.width); }
    root.addEventListener("pointerdown", function (ev) { drag = true; root.setPointerCapture(ev.pointerId); at(ev); });
    root.addEventListener("pointermove", function (ev) { if (drag) at(ev); });
    root.addEventListener("pointerup", function () { drag = false; });
    root.addEventListener("pointercancel", function () { drag = false; });
    root.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft") { set(pos - 4); ev.preventDefault(); }
      if (ev.key === "ArrowRight") { set(pos + 4); ev.preventDefault(); }
      if (ev.key === "Home") { set(0); ev.preventDefault(); }
      if (ev.key === "End") { set(100); ev.preventDefault(); }
    });
    // a short hint animation the first time it scrolls into view
    if (!reduceMotion) {
      var done = false;
      onVisible(root, function (vis) {
        if (!vis || done) return;
        done = true;
        var t0 = performance.now(), base = pos;
        (function anim(t) {
          var k = (t - t0) / 1400;
          if (k > 1 || drag) return;
          set(base + 14 * Math.sin(k * Math.PI * 2) * (1 - k));
          requestAnimationFrame(anim);
        })(t0);
      }, 0.6);
    }
    return { set: set };
  }

  // ------------------------------------------------------------------ stepper
  function Stepper(root, opts) {
    root = $(root);
    var tabs = $all(".tabs button", root);
    var img = $(".view img", root);
    var cap = $(".scap", root);
    var badge = $(".badge", root);
    var steps = opts.steps;
    // preload
    steps.forEach(function (s) { var im = new Image(); im.src = s.img; });
    function go(i, focus) {
      tabs.forEach(function (b, k) {
        b.setAttribute("aria-selected", k === i ? "true" : "false");
        b.tabIndex = k === i ? 0 : -1;
      });
      if (focus) tabs[i].focus();
      var s = steps[i];
      if (img.getAttribute("src") !== s.img) {
        img.style.opacity = 0.25;
        var im = new Image();
        im.onload = function () { img.src = s.img; img.alt = s.alt || ""; img.style.opacity = 1; };
        im.src = s.img;
      }
      if (cap) cap.innerHTML = s.caption;
      if (badge) badge.innerHTML = s.badge;
      if (opts.onChange) opts.onChange(i, s);
    }
    tabs.forEach(function (b, i) {
      b.setAttribute("role", "tab");
      b.addEventListener("click", function () { go(i); });
      b.addEventListener("keydown", function (ev) {
        if (ev.key === "ArrowRight") { go((i + 1) % tabs.length, true); ev.preventDefault(); }
        if (ev.key === "ArrowLeft") { go((i - 1 + tabs.length) % tabs.length, true); ev.preventDefault(); }
      });
    });
    go(opts.start || 0);
    return { go: go };
  }

  // ------------------------------------------------------------------ bars
  function Bars(root, rows, opts) {
    root = $(root);
    opts = opts || {};
    var max = opts.max || Math.max.apply(null, rows.map(function (r) { return r.value; }));
    root.classList.add("bars");
    var fills = [];
    rows.forEach(function (r) {
      var row = h("div", "bar", root);
      h("div", "bl", row, r.label);
      var bt = h("div", "bt", row);
      var f = h("div", "bf", bt);
      f.style.background = r.color;
      f.style.width = (100 * r.value / max) * (opts.scale || 0.78) + "%";
      fills.push(f);
      h("div", "bv", bt, "<b>" + fmtInt(r.value) + "</b> " + (opts.unit || "") + (r.x ? '<span class="x">' + r.x + "</span>" : ""));
    });
    if (!reduceMotion) {
      fills.forEach(function (f) { f.style.transform = "scaleX(0)"; f.style.transition = "transform 0.9s cubic-bezier(.2,.7,.2,1)"; });
      var shown = false;
      onVisible(root, function (vis) {
        if (vis && !shown) { shown = true; fills.forEach(function (f, i) { setTimeout(function () { f.style.transform = "scaleX(1)"; }, 60 * i); }); }
      }, 0.3);
    }
  }

  // ------------------------------------------------------------------ segmented control
  function Seg(root, onChange) {
    root = $(root);
    var bs = $all("button", root);
    bs.forEach(function (b, i) {
      b.type = "button";
      b.addEventListener("click", function () {
        bs.forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
        onChange(b.getAttribute("data-v") || i, i);
      });
    });
  }

  // ------------------------------------------------------------------ misc
  function initBib() {
    $all(".bib").forEach(function (box) {
      var btn = $("button", box), pre = $("pre", box);
      if (!btn || !pre) return;
      btn.addEventListener("click", function () {
        var txt = pre.textContent;
        var ok = function () { btn.textContent = "Copied"; setTimeout(function () { btn.textContent = "Copy"; }, 1600); };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(txt).then(ok, fallback);
        else fallback();
        function fallback() {
          var r = document.createRange(); r.selectNodeContents(pre);
          var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          try { document.execCommand("copy"); ok(); } catch (e) { btn.textContent = "Select + copy"; }
        }
      });
    });
  }
  function initMath() {
    if (window.renderMathInElement) {
      window.renderMathInElement(document.body, {
        delimiters: [{ left: "\\[", right: "\\]", display: true }, { left: "\\(", right: "\\)", display: false }],
        throwOnError: false
      });
    }
  }
  // sticky section bar: underline the section currently in view
  function initSecbar() {
    var bar = $(".secbar");
    if (!bar) return;
    var nav = $("nav", bar) || bar;
    var items = $all("a[href^='#']", bar).map(function (a) {
      return { a: a, s: document.getElementById(a.getAttribute("href").slice(1)) };
    }).filter(function (x) { return x.s; });
    if (!items.length) return;
    var current = null, ticking = false;
    function update() {
      ticking = false;
      var y = window.scrollY + Math.max(bar.offsetHeight + 40, window.innerHeight * 0.3);
      var cur = null;
      items.forEach(function (it) { if (it.s.getBoundingClientRect().top + window.scrollY <= y) cur = it; });
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = items[items.length - 1];
      if (cur === current) return;
      current = cur;
      items.forEach(function (it) { if (it === cur) it.a.setAttribute("aria-current", "true"); else it.a.removeAttribute("aria-current"); });
      if (cur && nav.scrollWidth > nav.clientWidth) {
        nav.scrollTo({ left: cur.a.offsetLeft - (nav.clientWidth - cur.a.offsetWidth) / 2, behavior: reduceMotion ? "auto" : "smooth" });
      }
    }
    window.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    window.addEventListener("resize", update);
    update();
  }

  document.addEventListener("DOMContentLoaded", function () {
    initBib();
    initSecbar();
    $all(".compare").forEach(Compare);
  });
  window.addEventListener("load", initMath);

  window.Site = {
    lineChart: function (r, c) { return new LineChart(r, c); },
    videoGroup: function (r, o) { return new VideoGroup(r, o); },
    compare: Compare,
    stepper: Stepper,
    bars: Bars,
    seg: Seg,
    fmt: { int: fmtInt, smart: fmtSmart, si: fmtSI }
  };
})();
