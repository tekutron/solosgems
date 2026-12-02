/* PDF Tools: everything runs in the browser with pdf.js (render) and
   pdf-lib (write). Files are never uploaded. */
(function () {
  "use strict";
  var L = window.pdfjsLib, P = window.PDFLib;
  L.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var pages = [];   // {id, kind: "pdf"|"img", doc, index, pg, bytes, type, w, h, rot, marks, sel, thumb}
  var nextId = 1, dragId = null, busy = false, baseName = "document";
  var grid = $("pt-grid"), status = $("pt-status"), tools = $("pt-tools"), drop = $("pt-drop");

  function say(t, err) { status.textContent = t || ""; status.classList.toggle("pt-err", !!err); }
  function seq(items, fn) { return items.reduce(function (p, x, i) { return p.then(function () { return fn(x, i); }); }, Promise.resolve()); }

  // ---- loading ----
  function addFiles(list) {
    var files = Array.prototype.slice.call(list);
    if (!files.length || busy) return;
    if (!pages.length) baseName = files[0].name.replace(/\.[^.]+$/, "") || "document";
    setBusy(true);
    say("Reading " + files.length + " file" + (files.length > 1 ? "s" : "") + "...");
    seq(files, addFile).then(function () { say(""); }, function (e) { say(e.message, true); })
      .then(function () { setBusy(false); draw(); });
  }

  function addFile(f) {
    if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) return f.arrayBuffer().then(function (b) { return addPdf(f.name, b); });
    if (/^image\/(png|jpeg)$/.test(f.type)) return f.arrayBuffer().then(function (b) { return addImage(b, f.type); });
    if (/^image\//.test(f.type)) return toPng(f).then(function (b) { return addImage(b, "image/png"); });
    return Promise.reject(new Error(f.name + ": only PDFs and images work here."));
  }

  function addPdf(name, buf) {
    var doc = { bytes: buf, lib: null };
    return L.getDocument({ data: buf.slice(0) }).promise.then(function (js) {
      var idx = [];
      for (var i = 0; i < js.numPages; i++) idx.push(i);
      return seq(idx, function (i) {
        return js.getPage(i + 1).then(function (pg) {
          var vp = pg.getViewport({ scale: 1 });
          var page = { id: nextId++, kind: "pdf", doc: doc, index: i, pg: pg, w: vp.width, h: vp.height, rot: 0, marks: [] };
          pages.push(page);
          return thumb(page);
        });
      });
    }, function (e) {
      throw new Error(name + (e && e.name === "PasswordException" ? " is password protected. Unlock it first." : " couldn't be read as a PDF."));
    });
  }

  function addImage(buf, type) {
    var page = { id: nextId++, kind: "img", bytes: buf, type: type, rot: 0, marks: [] };
    return loadImg(page).then(function (im) {
      var k = Math.min(1, 842 / Math.max(im.naturalWidth, im.naturalHeight));
      page.w = im.naturalWidth * k;
      page.h = im.naturalHeight * k;
      pages.push(page);
      return thumb(page);
    });
  }

  function toPng(f) {
    return new Promise(function (ok, bad) {
      var im = new Image();
      im.onload = function () {
        var c = el("canvas");
        c.width = im.naturalWidth; c.height = im.naturalHeight;
        c.getContext("2d").drawImage(im, 0, 0);
        URL.revokeObjectURL(im.src);
        c.toBlob(function (b) { b.arrayBuffer().then(ok, bad); }, "image/png");
      };
      im.onerror = function () { bad(new Error(f.name + " couldn't be read as an image.")); };
      im.src = URL.createObjectURL(f);
    });
  }

  function loadImg(page) {
    if (page.im) return Promise.resolve(page.im);
    return new Promise(function (ok, bad) {
      var im = new Image();
      im.onload = function () { page.im = im; ok(im); };
      im.onerror = function () { bad(new Error("An image couldn't be read.")); };
      im.src = URL.createObjectURL(new Blob([page.bytes], { type: page.type }));
    });
  }

  // ---- rendering ----
  // Maps between canvas pixels and PDF points for a page at a given scale.
  function mapper(page, scale) {
    if (page.kind === "pdf") {
      var vp = page.pg.getViewport({ scale: scale });
      return {
        vp: vp,
        toPt: function (x, y) { return vp.convertToPdfPoint(x, y); },
        toPx: function (x, y) { return vp.convertToViewportPoint(x, y); }
      };
    }
    return {
      vp: { width: page.w * scale, height: page.h * scale },
      toPt: function (x, y) { return [x / scale, page.h - y / scale]; },
      toPx: function (x, y) { return [x * scale, (page.h - y) * scale]; }
    };
  }

  function renderTo(page, scale) {
    var m = mapper(page, scale), c = el("canvas");
    c.width = Math.ceil(m.vp.width); c.height = Math.ceil(m.vp.height);
    var ctx = c.getContext("2d");
    if (page.kind === "img") return loadImg(page).then(function (im) { ctx.drawImage(im, 0, 0, c.width, c.height); return c; });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    return page.pg.render({ canvasContext: ctx, viewport: m.vp }).promise.then(function () { return c; });
  }

  function paintMarks(ctx, page, m, scale) {
    page.marks.forEach(function (k) {
      var a = m.toPx(k.x, k.y);
      if (k.t === "text") {
        ctx.fillStyle = "#000";
        ctx.font = k.size * scale + "px Helvetica, Arial, sans-serif";
        ctx.fillText(k.text, a[0], a[1]);
      } else if (k.t === "sign") {
        var hgt = k.w * k.ratio * scale;
        ctx.drawImage(k.img, a[0], a[1] - hgt, k.w * scale, hgt);
      } else if (k.t === "box") {
        var b = m.toPx(k.x2, k.y2);
        ctx.fillStyle = "#000";
        ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      }
    });
  }

  // Page with its edits baked in, as a canvas.
  function flat(page, scale) {
    return renderTo(page, scale).then(function (c) {
      paintMarks(c.getContext("2d"), page, mapper(page, scale), scale);
      return c;
    });
  }

  function thumb(page) {
    return flat(page, 140 / Math.max(page.w, page.h * 0.78)).then(function (c) { page.thumb = c; });
  }

  // ---- page grid ----
  function draw() {
    grid.innerHTML = "";
    tools.hidden = !pages.length;
    var n = pages.filter(function (p) { return p.sel; }).length;
    $("pt-count").textContent = pages.length + " page" + (pages.length === 1 ? "" : "s") + (n ? ", " + n + " selected" : "");
    pages.forEach(function (p, i) {
      var li = el("li", "pt-page" + (p.sel ? " sel" : ""));
      li.draggable = true;
      var box = el("div", "pt-thumb");
      p.thumb.style.transform = "rotate(" + p.rot + "deg)";
      box.appendChild(p.thumb);
      li.appendChild(box);
      li.appendChild(el("span", "pt-num", "Page " + (i + 1)));
      var ed = el("button", "", "Edit");
      ed.type = "button";
      ed.addEventListener("click", function (e) { e.stopPropagation(); edit(p); });
      li.appendChild(ed);
      li.addEventListener("click", function () { p.sel = !p.sel; draw(); });
      li.addEventListener("dragstart", function (e) { dragId = p.id; e.dataTransfer.effectAllowed = "move"; });
      li.addEventListener("dragend", function () { dragId = null; });
      li.addEventListener("dragover", function (e) { if (dragId) e.preventDefault(); });
      li.addEventListener("drop", function (e) {
        if (!dragId) return;
        e.preventDefault();
        e.stopPropagation();
        var from = pages.findIndex(function (q) { return q.id === dragId; });
        var moved = pages.splice(from, 1)[0];
        pages.splice(pages.indexOf(p) + (from <= i ? 1 : 0), 0, moved);
        dragId = null;
        draw();
      });
      grid.appendChild(li);
    });
  }

  function selected() { return pages.filter(function (p) { return p.sel; }); }
  function targets() { var s = selected(); return s.length ? s : pages; }

  function move(dir) {
    var s = selected();
    if (!s.length) return say("Select the pages to move first.");
    var order = dir < 0 ? pages.slice() : pages.slice().reverse();
    for (var i = 1; i < order.length; i++) {
      if (order[i].sel && !order[i - 1].sel) { var t = order[i - 1]; order[i - 1] = order[i]; order[i] = t; }
    }
    pages = dir < 0 ? order : order.reverse();
  }

  var acts = {
    all: function () { pages.forEach(function (p) { p.sel = true; }); },
    none: function () { pages.forEach(function (p) { p.sel = false; }); },
    rotate: function () { targets().forEach(function (p) { p.rot = (p.rot + 90) % 360; }); },
    earlier: function () { move(-1); },
    later: function () { move(1); },
    dup: function () {
      var s = selected();
      if (!s.length) return say("Select the pages to duplicate first.");
      s.forEach(function (p) {
        var c = Object.assign({}, p, { id: nextId++, sel: false, marks: p.marks.slice(), thumb: el("canvas") });
        c.thumb.width = p.thumb.width; c.thumb.height = p.thumb.height;
        c.thumb.getContext("2d").drawImage(p.thumb, 0, 0);
        pages.splice(pages.indexOf(p) + 1, 0, c);
      });
    },
    del: function () {
      if (!selected().length) return say("Select the pages to delete first.");
      pages = pages.filter(function (p) { return !p.sel; });
    },
    clear: function () { pages = []; closeEditor(); say(""); },
    save: function () { return build(pages).then(function (b) { download(b, baseName + "-edited.pdf"); }); },
    split: function () {
      var zip = new window.JSZip(), list = targets();
      return seq(list, function (p, i) {
        say("Splitting " + (i + 1) + " of " + list.length + "...");
        return build([p]).then(function (b) { zip.file(baseName + "-page-" + (pages.indexOf(p) + 1) + ".pdf", b); });
      }).then(function () { return zip.generateAsync({ type: "blob" }); })
        .then(function (b) { download(b, baseName + "-pages.zip"); });
    },
    png: function () {
      var zip = new window.JSZip(), list = targets();
      return seq(list, function (p, i) {
        say("Rendering " + (i + 1) + " of " + list.length + "...");
        return flat(p, 2).then(function (c) { return blobOf(turn(c, p.rot), "image/png"); })
          .then(function (b) { zip.file(baseName + "-page-" + (pages.indexOf(p) + 1) + ".png", b); });
      }).then(function () { return zip.generateAsync({ type: "blob" }); })
        .then(function (b) { download(b, baseName + "-images.zip"); });
    },
    text: function () {
      var out = [];
      return seq(targets(), function (p) {
        if (p.kind !== "pdf") return;
        if (p.marks.some(function (k) { return k.t === "box"; })) return out.push("--- Page " + (pages.indexOf(p) + 1) + " ---\n[redacted page, text not exported]");
        return p.pg.getTextContent().then(function (tc) {
          out.push("--- Page " + (pages.indexOf(p) + 1) + " ---\n" + tc.items.map(function (it) { return it.str + (it.hasEOL ? "\n" : ""); }).join(""));
        });
      }).then(function () {
        if (!out.join("").replace(/--- Page \d+ ---/g, "").trim()) throw new Error("No text layer found. Scanned pages are just pictures of text.");
        download(new Blob([out.join("\n\n")], { type: "text/plain" }), baseName + ".txt");
      });
    }
  };

  function turn(c, rot) {
    if (!rot) return c;
    var o = el("canvas"), side = rot % 180 !== 0;
    o.width = side ? c.height : c.width; o.height = side ? c.width : c.height;
    var ctx = o.getContext("2d");
    ctx.translate(o.width / 2, o.height / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.drawImage(c, -c.width / 2, -c.height / 2);
    return o;
  }

  function blobOf(c, type) { return new Promise(function (ok) { c.toBlob(ok, type, 0.92); }); }

  function download(blob, name) {
    var a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  function setBusy(on) {
    busy = on;
    Array.prototype.forEach.call(tools.querySelectorAll("button"), function (b) { b.disabled = on; });
  }

  tools.addEventListener("click", function (e) {
    var act = e.target.getAttribute && e.target.getAttribute("data-act");
    if (!act || busy) return;
    say("");
    var r = acts[act]();
    if (r && r.then) {
      setBusy(true);
      say("Working...");
      r.then(function () { say("Done. Check your downloads."); }, function (err) { say(err.message || "Something went wrong.", true); })
        .then(function () { setBusy(false); });
    } else {
      draw();
    }
  });

  // ---- writing ----
  function build(list) {
    var out, font, sigs = {};
    var wm = $("pt-wm").value.trim(), nums = $("pt-nums").checked;
    return P.PDFDocument.create().then(function (d) {
      out = d;
      return out.embedFont(P.StandardFonts.Helvetica);
    }).then(function (f) {
      font = f;
      return seq(list, function (p) {
        var redact = p.marks.some(function (k) { return k.t === "box"; });
        if (redact || p.kind === "img") {
          // Images, and pages with redactions, go in as one flat picture.
          var scale = p.kind === "img" ? 1 : 2;
          var job = p.kind === "img" && !p.marks.length
            ? (p.type === "image/png" ? out.embedPng(p.bytes) : out.embedJpg(p.bytes))
            : flat(p, p.kind === "img" ? Math.max(1, 1600 / Math.max(p.w, p.h)) : scale)
              .then(function (c) { return blobOf(c, "image/jpeg"); })
              .then(function (b) { return b.arrayBuffer(); })
              .then(function (b) { return out.embedJpg(b); });
          return job.then(function (img) {
            var w = p.kind === "img" ? p.w : img.width / scale, h = p.kind === "img" ? p.h : img.height / scale;
            var pg = out.addPage([w, h]);
            pg.drawImage(img, { x: 0, y: 0, width: w, height: h });
            pg.setRotation(P.degrees(p.rot));
          });
        }
        var load = p.doc.lib ? Promise.resolve(p.doc.lib) : P.PDFDocument.load(p.doc.bytes, { ignoreEncryption: true }).then(function (l) { return (p.doc.lib = l); });
        return load.then(function (lib) { return out.copyPages(lib, [p.index]); }).then(function (cp) {
          var pg = out.addPage(cp[0]), r0 = pg.getRotation().angle || 0;
          pg.setRotation(P.degrees((r0 + p.rot) % 360));
          return seq(p.marks, function (k) {
            if (k.t === "text") return pg.drawText(k.text, { x: k.x, y: k.y, size: k.size, font: font, rotate: P.degrees(r0) });
            var em = sigs[k.png] ? Promise.resolve(sigs[k.png]) : out.embedPng(k.png).then(function (i) { return (sigs[k.png] = i); });
            return em.then(function (img) { pg.drawImage(img, { x: k.x, y: k.y, width: k.w, height: k.w * k.ratio, rotate: P.degrees(r0) }); });
          });
        });
      });
    }).then(function () {
      var all = out.getPages();
      all.forEach(function (pg, i) {
        var s = pg.getSize();
        if (wm) pg.drawText(wm, { x: s.width * 0.18, y: s.height * 0.3, size: Math.min(s.width, s.height) / 9, font: font, rotate: P.degrees(35), opacity: 0.15 });
        if (nums) {
          var t = (i + 1) + " / " + all.length;
          pg.drawText(t, { x: (s.width - font.widthOfTextAtSize(t, 10)) / 2, y: 18, size: 10, font: font });
        }
      });
      out.setTitle(""); out.setAuthor(""); out.setSubject(""); out.setKeywords([]);
      out.setCreator("Solos Gems PDF Tools"); out.setProducer("pdf-lib");
      return out.save();
    }).then(function (bytes) {
      return new Blob([bytes], { type: "application/pdf" });
    }, function (e) {
      if (/WinAnsi/.test(e.message)) throw new Error("Text marks can only use basic Latin characters for now.");
      throw e;
    });
  }

  // ---- page editor ----
  var cv = $("pt-canvas"), ctx = cv.getContext("2d"), ed = null, down = null;

  function mode() { return document.querySelector("input[name=pt-mode]:checked").value; }

  function edit(p) {
    var width = Math.min(900, $("pt-editor").parentNode.clientWidth - 30);
    var scale = width / p.w;
    $("pt-editor").hidden = false;
    say("Loading page...");
    renderTo(p, scale).then(function (base) {
      ed = { page: p, scale: scale, base: base, m: mapper(p, scale) };
      cv.width = base.width; cv.height = base.height;
      paint();
      say("");
      $("pt-editor").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function paint(extra) {
    ctx.drawImage(ed.base, 0, 0);
    paintMarks(ctx, ed.page, ed.m, ed.scale);
    if (extra) {
      ctx.fillStyle = "rgba(0,0,0,0.6)";
      ctx.fillRect(extra[0], extra[1], extra[2], extra[3]);
    }
  }

  function at(e) {
    var r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height];
  }

  cv.addEventListener("pointerdown", function (e) { if (ed) { down = at(e); cv.setPointerCapture(e.pointerId); } });
  cv.addEventListener("pointermove", function (e) {
    if (!ed || !down || mode() !== "box") return;
    var a = at(e);
    paint([Math.min(a[0], down[0]), Math.min(a[1], down[1]), Math.abs(a[0] - down[0]), Math.abs(a[1] - down[1])]);
  });
  cv.addEventListener("pointerup", function (e) {
    if (!ed || !down) return;
    var a = at(e), pt = ed.m.toPt(a[0], a[1]), m = mode(), start = down;
    down = null;
    if (m === "text") {
      var text = $("pt-text").value;
      if (!text.trim()) return say("Type the text first.");
      ed.page.marks.push({ t: "text", text: text, size: +$("pt-size").value || 14, x: pt[0], y: pt[1] });
    } else if (m === "sign") {
      if (!sigInk) return say("Draw your signature in the box first.");
      var img = new Image();
      img.src = sig.toDataURL("image/png");
      var mark = { t: "sign", png: img.src, img: img, w: 150, ratio: sig.height / sig.width, x: pt[0], y: pt[1] };
      ed.page.marks.push(mark);
      img.onload = function () { paint(); };
      return;
    } else {
      if (Math.abs(a[0] - start[0]) < 4 || Math.abs(a[1] - start[1]) < 4) return paint();
      var s = ed.m.toPt(start[0], start[1]);
      ed.page.marks.push({ t: "box", x: s[0], y: s[1], x2: pt[0], y2: pt[1] });
    }
    say("");
    paint();
  });

  Array.prototype.forEach.call(document.querySelectorAll("input[name=pt-mode]"), function (r) {
    r.addEventListener("change", function () {
      $("pt-sigbox").hidden = mode() !== "sign";
      $("pt-ehint").textContent = {
        text: "Tap the page to place text.",
        sign: "Tap the page where the signature's bottom-left corner goes.",
        box: "Drag over anything to black it out. Redacted pages are flattened to an image on save so the hidden text is truly gone."
      }[mode()];
    });
  });

  $("pt-undo").addEventListener("click", function () { if (ed) { ed.page.marks.pop(); paint(); } });
  $("pt-done").addEventListener("click", function () {
    var p = ed && ed.page;
    closeEditor();
    if (p) thumb(p).then(draw);
  });
  function closeEditor() { ed = null; $("pt-editor").hidden = true; }

  // signature pad
  var sig = $("pt-sig"), sctx = sig.getContext("2d"), sigInk = false, sigLast = null;
  sctx.lineWidth = 2.5; sctx.lineCap = "round"; sctx.strokeStyle = "#0b1f5c";
  function sat(e) { var r = sig.getBoundingClientRect(); return [(e.clientX - r.left) * sig.width / r.width, (e.clientY - r.top) * sig.height / r.height]; }
  sig.addEventListener("pointerdown", function (e) { sigLast = sat(e); sig.setPointerCapture(e.pointerId); });
  sig.addEventListener("pointermove", function (e) {
    if (!sigLast) return;
    var a = sat(e);
    sctx.beginPath(); sctx.moveTo(sigLast[0], sigLast[1]); sctx.lineTo(a[0], a[1]); sctx.stroke();
    sigLast = a; sigInk = true;
  });
  sig.addEventListener("pointerup", function () { sigLast = null; });
  $("pt-sig-clear").addEventListener("click", function () { sctx.clearRect(0, 0, sig.width, sig.height); sigInk = false; });

  // ---- file input and drop ----
  $("pt-file").addEventListener("change", function () { addFiles(this.files); this.value = ""; });
  document.addEventListener("dragover", function (e) {
    if (dragId) return;
    e.preventDefault();
    drop.classList.add("over");
  });
  document.addEventListener("dragleave", function (e) { if (!e.relatedTarget) drop.classList.remove("over"); });
  document.addEventListener("drop", function (e) {
    if (dragId) return;
    e.preventDefault();
    drop.classList.remove("over");
    addFiles(e.dataTransfer.files);
  });
})();
