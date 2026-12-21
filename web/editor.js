"use strict";
// ---------- detail ----------
// Panel groups: the preset keys each one holds (for its changed dot and
// its reset), and which start closed.
const GROUPS = {
  tone: ["exposure","contrast","blackness","highlight","fillLight","maxDetail"],
  colour: ["saturation","wbTemp","wbTint","r","g","b","colorMode"],
  mono: ["mono","monoMixSet","monoR","monoG","monoB","monoTone","monoShadeRadius","monoShadeAmount","monoGrainSize","monoGrainRough"],
  detail: ["sharpness","sppDetail","chromaSmooth"],
  layer: ["layerBottom","layerMiddle","layerTop","filter"],
  film: ["grain","halation","bloom","filmWidth","film","developer","devTime","push","filter","paper","grade","ccY","ccM","ccC","printExp","dirCouplers","nd","ndMetered","gnd","gndAngle","gndPos","gndSoft"],
  grading: ["curveL","curveR","curveG","curveB","hsl","splitShadowHue","splitShadowSat","splitHighHue","splitHighSat","splitBalance","vignetteAmount","vignetteMid"],
  geometry: [], snapshots: [], export: [], keys: [],
};
const GROUPS_CLOSED = new Set(store.get("groupsClosed", ["keys", "snapshots", "grading"]));

function paintFader(inp){
  if (!inp) return;
  const min = parseFloat(inp.min), max = parseFloat(inp.max), val = parseFloat(inp.value);
  if (!isFinite(min) || !isFinite(max) || max <= min) return;
  const pct = Math.max(0, Math.min(100, (val - min) / (max - min) * 100));
  const col = inp.dataset.col || "var(--accent)";
  if (min < 0 && max > 0){
    const z = (-min) / (max - min) * 100;
    const lo = Math.min(z, pct), hi = Math.max(z, pct);
    inp.style.setProperty("--track", `linear-gradient(90deg,var(--well) ${lo.toFixed(1)}%,${col} ${lo.toFixed(1)}%,${col} ${hi.toFixed(1)}%,var(--well) ${hi.toFixed(1)}%)`);
  } else {
    inp.style.setProperty("--track", `linear-gradient(90deg,${col} 0%,${col} ${pct.toFixed(1)}%,var(--well) ${pct.toFixed(1)}%,var(--well) 100%)`);
  }
}
function paintAllFaders(){
  document.querySelectorAll('#panel input[type="range"]').forEach(paintFader);
}
function syncModeDeck(){
  const cull = typeof CULL !== "undefined" && CULL.on;
  const lib = !cull && $("#libraryView")?.classList.contains("on");
  const cmp = !cull && !lib && $("#compareView")?.classList.contains("on");
  const det = !cull && !lib && !cmp && $("#detail")?.classList.contains("on");
  const film = !cull && !lib && !cmp && !det && !!S.filmTab;
  const looks = !cull && !lib && !cmp && !det && !film;
  $("#modeLibrary")?.classList.toggle("on", lib);
  $("#modeDevelop")?.classList.toggle("on", det);
  $("#modeLooks")?.classList.toggle("on", looks);
  $("#modeFilm")?.classList.toggle("on", film);
  $("#modeCompare")?.classList.toggle("on", cmp);
  $("#modeCull")?.classList.toggle("on", cull);
}
function hideExtraViews(){
  $("#libraryView")?.classList.remove("on");
  $("#compareView")?.classList.remove("on");
}
function openLibraryView(){
  if (CULL.on) cullClose(true);
  $("#detail").classList.remove("on");
  $("#gridView").style.display = "none";
  $("#compareView")?.classList.remove("on");
  $("#libraryView")?.classList.add("on");
  syncModeDeck();
  paintLibraryGrid();
}
function paintLibraryGrid(){
  const grid = $("#libGrid");
  if (!grid) return;
  const list = visiblePhotos();
  if ($("#libCount")) $("#libCount").textContent = `${list.length} photos`;
  grid.innerHTML = list.map(p => {
    const sel = S.sel.has(p.id) || S.photo?.id === p.id;
    return `<div class="libCard${sel ? " sel" : ""}" data-id="${esc(p.id)}">
      <div class="img"><img loading="lazy" src="/api/thumb?id=${p.id}"></div>
      <div class="cap"><b title="${esc(p.folder + "/" + p.name)}">${esc(p.name)}</b><button class="lstar${p.favorite ? " on" : ""}" data-id="${esc(p.id)}" title="Star">★</button><button class="ldev" data-id="${esc(p.id)}" title="Develop">Dev</button></div>
    </div>`;
  }).join("");
  grid.querySelectorAll(".libCard").forEach(card => {
    card.onclick = e => {
      if (e.target.closest("button")) return;
      photoClicked(card.dataset.id, e);
      paintLibraryGrid();
    };
    card.ondblclick = () => {
      hideExtraViews();
      selectPhoto(card.dataset.id);
      openDetail(S.idx >= 0 ? S.idx : -1);
    };
  });
  grid.querySelectorAll(".lstar").forEach(b => b.onclick = async e => {
    e.stopPropagation(); await toggleFavorite(b.dataset.id); paintLibraryGrid();
  });
  grid.querySelectorAll(".ldev").forEach(b => b.onclick = e => {
    e.stopPropagation(); hideExtraViews(); selectPhoto(b.dataset.id); openDetail(S.idx >= 0 ? S.idx : -1);
  });
}

const CMP = {a: null, b: null};
function openCompareView(){
  if (CULL.on) cullClose(true);
  const vis = visiblePhotos();
  if (!vis.length){ toast("No photos to compare.", 3000); return; }
  const picked = [...S.sel].map(id => vis.find(p => p.id === id)).filter(Boolean);
  if (picked.length >= 2){ CMP.a = picked[0]; CMP.b = picked[1]; }
  else {
    const cur = S.photo || vis[0];
    const idx = Math.max(0, vis.findIndex(p => p.id === cur.id));
    CMP.a = cur;
    CMP.b = vis[(idx + 1) % vis.length];
  }
  $("#detail").classList.remove("on");
  $("#gridView").style.display = "none";
  $("#libraryView")?.classList.remove("on");
  $("#compareView")?.classList.add("on");
  syncModeDeck();
  paintCompareView();
}
function paintCompareView(){
  for (const [k, ph] of [["A", CMP.a], ["B", CMP.b]]){
    if (!ph) continue;
    $("#cmpImg" + k).src = "/api/cullimg?id=" + encodeURIComponent(ph.id);
    $("#cmpName" + k).textContent = ph.name;
    $("#cmpInfo" + k).textContent = cullInfoText(ph);
    $("#cmpStar" + k).classList.toggle("on", !!ph.favorite);
    $("#cmpRej" + k).classList.toggle("on", !!ph.reject);
  }
}

function setStation(st){
  const panel = $("#panel");
  if (!panel) return;
  panel.dataset.activeSt = st;
  store.set("station", st);
  document.querySelectorAll("#signalFlow .sfBtn").forEach(b => b.classList.toggle("on", b.dataset.st === st));
  if (st === "film") paintFilmRack();
  if (st === "glass") paintGlassDiscs();
  // Ensure the primary module in the chosen station is open so the user sees controls immediately.
  const firstOpen = {sensor: "tone", glass: "layer", film: "film", darkroom: "grading", output: "export"}[st];
  const grp = firstOpen && document.querySelector(`#panel .grp[data-g="${firstOpen}"]`);
  if (grp && grp.classList.contains("closed")){
    grp.classList.remove("closed");
    GROUPS_CLOSED.delete(firstOpen);
  }
}

const GLASS_PRESETS = [
  {id: "", label: "Clear", col: "radial-gradient(circle at 35% 30%,#eef6ff33,#222a3888)"},
  {id: "yellow", label: "Yell 8", col: "radial-gradient(circle at 35% 30%,#fff48a,#c9a212)"},
  {id: "orange", label: "Orng 21", col: "radial-gradient(circle at 35% 30%,#ffb347,#c8560a)"},
  {id: "red", label: "Red 25", col: "radial-gradient(circle at 35% 30%,#ff6060,#9a1010)"},
  {id: "green", label: "Grn 11", col: "radial-gradient(circle at 35% 30%,#88e898,#1e7a34)"},
  {id: "blue", label: "Blue 47", col: "radial-gradient(circle at 35% 30%,#70b8ff,#174b9e)"},
  {id: "ir-ir590", label: "OG590 IR", col: "radial-gradient(circle at 35% 30%,#ff5533,#5c0814)"},
  {id: "ir-ir720", label: "RG715 IR", col: "radial-gradient(circle at 35% 30%,#781828,#140408)"},
];
// Live GPU hover-preview for Optical Glass Discs & Film Cartridges.
const HOVER_PREV = {saved: null, timer: null, active: false};
function hoverPreviewStart(mutator){
  if (!gpuUsable() || !S.params) return;
  clearTimeout(HOVER_PREV.timer);
  HOVER_PREV.timer = setTimeout(() => {
    if (!HOVER_PREV.active){
      HOVER_PREV.saved = {...S.params};
      HOVER_PREV.active = true;
    }
    const prevApplying = HIST.applying;
    HIST.applying = true;
    try {
      S.params = {...HOVER_PREV.saved};
      mutator(S.params);
      gpuNow();
    } finally {
      HIST.applying = prevApplying;
    }
  }, 90);
}
function hoverPreviewEnd(){
  clearTimeout(HOVER_PREV.timer);
  if (!HOVER_PREV.active || !HOVER_PREV.saved) return;
  const prevApplying = HIST.applying;
  HIST.applying = true;
  try {
    S.params = {...HOVER_PREV.saved};
    HOVER_PREV.saved = null;
    HOVER_PREV.active = false;
    gpuNow();
  } finally {
    HIST.applying = prevApplying;
  }
}
function hoverPreviewCommit(){
  clearTimeout(HOVER_PREV.timer);
  if (HOVER_PREV.active && HOVER_PREV.saved){
    S.params = {...HOVER_PREV.saved};
  }
  HOVER_PREV.saved = null;
  HOVER_PREV.active = false;
}

function paintGlassDiscs(){
  const box = $("#glassDiscs");
  if (!box) return;
  const cur = S.params?.filter || "";
  const active = GLASS_PRESETS.find(g => g.id === cur);
  if ($("#glassActive")) $("#glassActive").textContent = active ? active.label.toUpperCase() : (cur ? cur.toUpperCase() : "CLEAR");
  box.innerHTML = GLASS_PRESETS.map(g =>
    `<button class="gDisc${cur === g.id ? " on" : ""}" data-fid="${esc(g.id)}" title="Mount ${esc(g.label)} optical filter (hover to preview)"><span class="lens" style="background:${g.col}"></span><span>${esc(g.label)}</span></button>`
  ).join("");
  box.querySelectorAll(".gDisc").forEach(btn => {
    btn.onmouseenter = () => hoverPreviewStart(p => { p.filter = btn.dataset.fid; });
    btn.onmouseleave = hoverPreviewEnd;
    btn.onclick = () => {
      hoverPreviewCommit();
      S.params.filter = btn.dataset.fid;
      syncSliders(); scheduleRender(); paintGlassDiscs();
    };
  });
}

function filmBrandColor(name, kind){
  const n = (name || "").toLowerCase();
  if (n.includes("kodak") || n.includes("portra") || n.includes("ektar") || n.includes("gold") || n.includes("tri-x") || n.includes("t-max")) return "#f0b342";
  if (n.includes("fuji") || n.includes("velvia") || n.includes("provia") || n.includes("superia") || n.includes("acros")) return "#3ec985";
  if (n.includes("ilford") || n.includes("hp5") || n.includes("fp4") || n.includes("delta")) return "#c6cedc";
  if (n.includes("cinestill")) return "#e64e4e";
  if (n.includes("agfa")) return "#ff7847";
  return kind === "bw" ? "#9aa3b5" : "#56b8ff";
}
function paintFilmRack(){
  const box = $("#filmRack");
  if (!box || !FILMS.length) return;
  const q = ($("#filmRackSearch")?.value || "").trim().toLowerCase();
  const cur = S.params?.film || "";
  const items = FILMS.map((f, i) => ({f, i, full: f.maker + " " + f.name})).filter(({f, full}) =>
    !q || `${full} ${f.kind} ${f.iso}`.toLowerCase().includes(q)
  );
  let html = `<button class="fCart${!cur ? " on" : ""}" data-fi="-1" style="--cart-col:#59637a"><span class="fn">None (Digital / SPP)</span><span class="fm"><span>BYPASS</span><span>RAW</span></span></button>`;
  html += items.slice(0, 60).map(({f, i, full}) => {
    const col = filmBrandColor(full, f.kind);
    const k = f.kind === "bw" ? "B&W" : f.kind === "slide" ? "SLIDE" : "NEG";
    return `<button class="fCart${cur === full ? " on" : ""}" data-fi="${i}" style="--cart-col:${col}" title="${esc(full)} (hover to preview)"><span class="fn">${esc(full)}</span><span class="fm"><span>${k}</span><span>ISO ${f.iso || "—"}</span></span></button>`;
  }).join("");
  box.innerHTML = html;
  box.querySelectorAll(".fCart").forEach(btn => {
    btn.onmouseenter = () => {
      const idx = +btn.dataset.fi;
      const f = idx < 0 ? null : FILMS[idx];
      hoverPreviewStart(p => {
        p.film = f ? (f.maker + " " + f.name) : "";
        p.mono = !!(f && f.bw);
      });
    };
    btn.onmouseleave = hoverPreviewEnd;
    btn.onclick = () => {
      hoverPreviewCommit();
      const idx = +btn.dataset.fi;
      useFilm(idx < 0 ? null : FILMS[idx]);
      paintFilmRack();
    };
  });
}

function paintGradeBank(){
  const bank = $("#gradeBank"), sel = $("#gradeSel");
  if (!bank || !sel) return;
  const opts = [...sel.options];
  const show = sel.style.display !== "none" && opts.length > 1;
  bank.style.display = show ? "flex" : "none";
  if (!show) return;
  bank.innerHTML = opts.map(o => `<button class="${o.value === sel.value ? "on" : ""}" data-g="${esc(o.value)}">${esc(o.textContent)}</button>`).join("");
  bank.querySelectorAll("button").forEach(b => {
    b.onclick = () => {
      S.params.grade = b.dataset.g;
      syncSliders(); scheduleRender();
    };
  });
}

function syncSignalFlow(){
  const stGroups = {
    sensor: ["tone", "colour", "detail", "geometry"],
    glass: ["layer"],
    film: ["film"],
    darkroom: ["mono", "grading"],
    output: [],
  };
  for (const [st, gs] of Object.entries(stGroups)){
    const ch = gs.some(g => document.querySelector(`#panel .grp[data-g="${g}"]`)?.classList.contains("changed"));
    document.querySelector(`#signalFlow .sfBtn[data-st="${st}"]`)?.classList.toggle("changed", ch);
  }
  const sp = $("#silPath");
  if (sp && S.photo){
    const src = S.photo.kind === "dng" ? "DNG" : (ACC.on ? "RAW 3-LAYER" : "CAM JPEG");
    const dst = (S.params?.filter || "").startsWith("ir-") ? "IR STACK" : (S.params?.film ? S.params.film.toUpperCase() : "SPP NEUTRAL");
    sp.textContent = `${src} → ${dst}`;
  }
  paintGlassDiscs();
  if ($("#panel")?.dataset.activeSt === "film") paintFilmRack();
}

function buildSliders(){
  // Each slider goes into its group: first in the group, except the layer
  // sliders, which follow the layer filter menu.
  for (const [k,label,min,max,step,g] of [...SLIDERS].reverse()){
    const html = `<div class="row" data-k="${k}"><div class="lab"><span>${label}</span><b title="double-click = reset">0</b></div><input type="range" min="${min}" max="${max}" step="${step}"></div>`;
    if (g !== "layer") $("#g-"+g).insertAdjacentHTML("afterbegin", html);
  }
  for (const [k,label,min,max,step,g] of SLIDERS){
    if (g === "layer") $("#g-layer").insertAdjacentHTML("beforeend", `<div class="row" data-k="${k}"><div class="lab"><span>${label}</span><b title="double-click = reset">0</b></div><input type="range" min="${min}" max="${max}" step="${step}"></div>`);
  }
  document.querySelectorAll("#panel .grp").forEach(grp => {
    const g = grp.dataset.g;
    grp.classList.toggle("closed", GROUPS_CLOSED.has(g));
    grp.classList.toggle("nokeys", !GROUPS[g]?.length);
    grp.querySelector(".gh").onclick = e => {
      if (e.target.closest(".greset")) return;
      grp.classList.toggle("closed");
      grp.classList.contains("closed") ? GROUPS_CLOSED.add(g) : GROUPS_CLOSED.delete(g);
      store.set("groupsClosed", [...GROUPS_CLOSED]);
    };
    grp.querySelector(".greset").onclick = () => {
      for (const k of GROUPS[g] || []) S.params[k] = S.base[k];
      syncSliders(); scheduleRender();
    };
  });
  document.querySelectorAll("#panel .row[data-k]").forEach(row => {
    const k = row.dataset.k, inp = row.querySelector("input");
    inp.oninput = () => {
      const v = +inp.value;
      if (k.startsWith("mono")) monoTakesOver();
      if (k === "monoR" || k === "monoG" || k === "monoB") setMixShare(k, v);
      else S.params[k] = v;
      if (k === "grain") S.params.grainSet = true;
      syncSliders(); scheduleRender();
    };
    // Release focus after a drag so the arrow keys go back to photo/preset
    // navigation instead of nudging this slider.
    inp.onchange = () => inp.blur();
    row.querySelector("b").ondblclick = () => { if (inp.disabled) return; S.params[k] = S.base[k]; if (k === "grain") S.params.grainSet = true; syncSliders(); scheduleRender(); };
  });
  $("#filmStock").onchange = () => {
    const v = $("#filmStock").value;
    useFilm(v === "" ? null : FILMS[+v]);
    $("#filmStock").blur();
  };
  $("#devSel").onchange = () => { S.params.developer = $("#devSel").value; S.params.devTime = 0; $("#devSel").blur(); syncSliders(); scheduleRender(); };
  $("#filmCmpBtn").onclick = () => { $("#filmCmpBtn").blur(); filmCompare(); };
  $("#filmCmpClose").onclick = filmCompareClose;
  $("#filmCmpKind").onchange = () => { store.set("cmpKind", $("#filmCmpKind").value); filmCompare(); };
  $("#filmCmpIso").onchange = () => { store.set("cmpIso", $("#filmCmpIso").value); filmCompare(); };
  $("#filmCmpPaper").onchange = () => { store.set("cmpPaper", $("#filmCmpPaper").value); filmCompare(); };
  $("#filmCmpCrop").onchange = () => { store.set("cmpCrop", $("#filmCmpCrop").value); filmCompare(); };
  // The choice of films and speed survives closing the dialog.
  $("#filmCmpKind").value = store.get("cmpKind", "colour");
  $("#filmCmpIso").value = store.get("cmpIso", "any");
  $("#filmCmpCrop").value = store.get("cmpCrop", "zoom") === "centre" ? "centre" : "zoom";
  $("#filmCmp").onclick = e => { if (e.target.id === "filmCmp") filmCompareClose(); };
  $("#paperSel").onchange = () => { S.params.paper = $("#paperSel").value; $("#paperSel").blur(); syncSliders(); scheduleRender(); };
  $("#gradeSel").onchange = () => { S.params.grade = $("#gradeSel").value; $("#gradeSel").blur(); syncSliders(); scheduleRender(); };
  for (const k of ["ccY", "ccM", "ccC", "printExp"]){
    $("#" + k).oninput = () => { S.params[k] = k === "printExp" ? Math.round(+$("#" + k).value * 6) / 6 : +$("#" + k).value; syncSliders(); scheduleRender(); };
    $("#" + k).onchange = e => e.target.blur();
    $("#" + k + "Val").ondblclick = () => { S.params[k] = 0; syncSliders(); scheduleRender(); };
  }
  $("#dirCouplers").oninput = () => { S.params.dirCouplers = +$("#dirCouplers").value / 100; syncSliders(); scheduleRender(); };
  $("#dirCouplers").onchange = e => e.target.blur();
  $("#dirCouplersVal").ondblclick = () => { S.params.dirCouplers = 0; syncSliders(); scheduleRender(); };
  $("#devTime").oninput = () => { S.params.devTime = +$("#devTime").value; syncSliders(); scheduleRender(); };
  $("#push").oninput = () => { S.params.push = snapPush(+$("#push").value); syncSliders(); scheduleRender(); };
  $("#devTime").onchange = $("#push").onchange = e => e.target.blur();
  $("#devTimeVal").ondblclick = () => { S.params.devTime = 0; syncSliders(); scheduleRender(); };
  $("#pushVal").ondblclick = () => { S.params.push = 0; syncSliders(); scheduleRender(); };
  $("#filmWidth").onchange = () => { S.params.filmWidth = +$("#filmWidth").value; $("#filmWidth").blur(); syncSliders(); scheduleRender(); };
  $("#ndSel").onchange = () => { S.params.nd = $("#ndSel").value; $("#ndSel").blur(); syncSliders(); scheduleRender(); };
  $("#ndMetered").onchange = () => { S.params.ndMetered = $("#ndMetered").checked; syncSliders(); scheduleRender(); };
  $("#gndSel").onchange = () => {
    const f = BRAND_FILTERS.find(x => x.id === $("#gndSel").value);
    S.params.gnd = $("#gndSel").value;
    if (f) S.params.gndSoft = f.hardness === "hard" ? 0.15 : 0.6;
    $("#gndSel").blur(); syncSliders(); scheduleRender();
  };
  $("#gndAngle").oninput = () => { S.params.gndAngle = +$("#gndAngle").value; syncSliders(); scheduleRender(); };
  $("#gndPos").oninput = () => { S.params.gndPos = +$("#gndPos").value / 100; syncSliders(); scheduleRender(); };
  $("#gndSoft").oninput = () => { S.params.gndSoft = +$("#gndSoft").value; syncSliders(); scheduleRender(); };
  $("#gndAngle").onchange = $("#gndPos").onchange = $("#gndSoft").onchange = e => e.target.blur();
  document.querySelector('#panel .row[data-k="grain"]').title = GRAIN_TIPS;
  document.querySelector('#panel .row[data-k="chromaSmooth"]').title = "Smooths the green and magenta patches a Foveon sensor shows at high ISO, without touching brightness or fine detail. 0 is off. Runs live on the GPU.";
  document.querySelector('#panel .row[data-k="sppDetail"]').title = "Sigma Photo Pro sharpens every raw development and gives no control over it. 100% is what SPP does; lower it for portraits, where the Merrill's micro-contrast reads as harsh; 0% is the development with no sharpening. It works on raw (Accurate) previews and exports, and is separate from the Sharpness slider.";
  $("#mode").onchange = () => { S.params.colorMode = +$("#mode").value; $("#mode").blur(); syncSliders(); scheduleRender(); };
  $("#mono").onchange = () => { S.params.mono = $("#mono").checked; syncSliders(); scheduleRender(); };
  // Max Detail used to be reachable only as a preset among the looks. It is
  // a development mode, so it is a switch here and combines with any look.
  $("#maxDetail").onchange = () => { S.params.maxDetail = $("#maxDetail").checked; syncSliders(); scheduleRender(); };
  $("#monoTone").onchange = () => { const v = $("#monoTone").value; monoTakesOver(); S.params.monoTone = v; $("#monoTone").blur(); syncSliders(); scheduleRender(); };
  const setMix = (r, g, b) => { monoTakesOver(); S.params.monoMixSet = true; S.params.monoR = r; S.params.monoG = g; S.params.monoB = b; syncSliders(); scheduleRender(); };
  $("#monoResetMix").onclick = () => { setMix(1/3, 1/3, 1/3); $("#monoResetMix").blur(); };
  // Clear the explicit mixer: the renderer then uses this photo's own
  // fresh-open mix, exactly as SPP does. Keep the ignored fields at the
  // preset's values so "dirty" still means what the user actually changed.
  $("#monoSPPMix").onclick = () => {
    monoTakesOver();
    S.params.monoMixSet = false;
    S.params.monoR = S.base.monoR; S.params.monoG = S.base.monoG; S.params.monoB = S.base.monoB;
    syncSliders(); scheduleRender(); $("#monoSPPMix").blur();
  };
  $("#rot").oninput = e => setRot(+e.target.value);
  $("#rot").onchange = e => e.target.blur();
  $("#rotL").onclick = () => setRot(rotOf(S.photo.id) + 90);
  $("#rotR").onclick = () => setRot(rotOf(S.photo.id) - 90);
  $("#rot0").onclick = () => setRot(0);
  $("#flipH").onclick = () => { if (!S.photo) return; const g = GEO[S.photo.id] || {}; setGeoPatch({flipH: !g.flipH}); };
  $("#flipV").onclick = () => { if (!S.photo) return; const g = GEO[S.photo.id] || {}; setGeoPatch({flipV: !g.flipV}); };
  $("#perspV").oninput = e => setGeoPatch({perspV: +e.target.value});
  $("#perspV").ondblclick = () => setGeoPatch({perspV: 0});
  $("#perspV").onchange = e => e.target.blur();
  $("#perspH").oninput = e => setGeoPatch({perspH: +e.target.value});
  $("#perspH").ondblclick = () => setGeoPatch({perspH: 0});
  $("#perspH").onchange = e => e.target.blur();
  $("#lensSearch").oninput = () => { buildLensSel(); $("#lensSearch").focus(); };
  $("#lensSearch").onsearch = () => buildLensSel();
  $("#lensSel").onchange = () => {
    S.params.filter = $("#lensSel").value;
    [S.params.layerBottom, S.params.layerMiddle, S.params.layerTop] = [0, 0, 0];
    $("#lensSel").blur(); syncSliders(); scheduleRender();
  };
  $("#layerPreset").onchange = () => {
    const v = $("#layerPreset").value;
    // "None" keeps a lens filter set in Film & Darkroom: colour, pad or infrared.
    const keep = S.params.filter || "";
    S.params.filter = v.startsWith("lens:") ? v.slice(5) : v === "" && (COLOUR_FILTERS.has(keep) || keep.startsWith("pad:") || keep.startsWith("ir-") || keep.startsWith("br-")) ? keep : "";
    [S.params.layerBottom, S.params.layerMiddle, S.params.layerTop] = v.startsWith("mix:") ? LAYER_MIX[v.slice(4)] : [0, 0, 0];
    $("#layerPreset").blur(); syncSliders(); scheduleRender();
  };
}

// The film library (/api/films), grouped by maker in the Film stock menu.
let FILMS = [];
async function filmsInit(){
  try { FILMS = await (await fetch("/api/films")).json(); } catch { return; }
  const kinds = {slide: "slide", neg: "B&W negative", cn: "colour negative", chromo: "chromogenic B&W"};
  const byMaker = {};
  FILMS.forEach((f, i) => (byMaker[f.maker] ||= []).push([f, i]));
  const grainLabel = f => f.kind === "cn"
    ? `G ${Math.round(f.grain * 10) / 10} est.` + (f.rms ? ` (RMS ${f.rms})` : f.pgi ? ` (PGI ${f.pgi})` : "")
    : f.rms ? "RMS " + f.rms : f.pgi ? "PGI " + f.pgi : f.grain_estimated ? "grain " + Math.round(f.grain) + " (estimated)" : "";
  $("#filmStock").insertAdjacentHTML("beforeend", Object.keys(byMaker).sort().map(m =>
    `<optgroup label="${esc(m)}">` + byMaker[m].map(([f, i]) =>
      `<option value="${i}"${f.grain || f.curve || f.color ? "" : " disabled"} title="${esc(f.src + (f.grain_note ? " — " + f.grain_note : "") + (f.rms_note ? " — " + f.rms_note : ""))}">${esc(f.name)}${f.iso ? " · ISO " + f.iso : ""} · ${kinds[f.kind] || f.kind}${grainLabel(f) ? " · " + grainLabel(f) : ""}${f.curve ? " · darkroom" : ""}${f.color ? (f.approximate ? " · approximate" : " · colour from data") : ""}</option>`).join("") + "</optgroup>").join(""));
  syncFilm();
}
// The printing papers (/api/papers).
let PAPERS = [];
async function papersInit(){
  try { PAPERS = await (await fetch("/api/papers")).json(); } catch { return; }
  syncFilm();
}
// The lens filters (/api/filters): the Wratten set, then real filters by
// brand and model (B+W 022/090/093, Hoya R72, Cokin 007, K&F IR720 …).
// Each catalogue entry states its basis: a measured SCHOTT glass curve, a
// documented Wratten equivalent, or the maker's published cutoff.
const WRATTEN_FILTERS = [
  ["yellow","Yellow (Wratten 8)"], ["deepyellow","Deep yellow (Wratten 15)"],
  ["orange","Orange (Wratten 21)"], ["red","Red (Wratten 25)"], ["deepred","Deep red (Wratten 29)"],
  ["yellowgreen","Yellow-green (Wratten 11)"], ["green","Green (Wratten 58)"], ["blue","Blue (Wratten 47)"],
  ["warm","Warming (81A)"], ["cool","Cooling (82A)"]
];
// The entries rendered on Kodak's measured transmittance. Wratten 47 is not
// among them: the compilation's printed curve and printed luminous
// transmittance disagree for it, so it keeps the logistic approximation.
const WRATTEN_MEASURED = new Set(["yellow","deepyellow","orange","red","deepred","yellowgreen","green","warm","cool"]);
const IR_LOOKS = [
  ["ir-fs-aerochrome","False colour, no lens filter"], ["ir-aerochrome","Aerochrome (Wratten 12)"],
  ["ir-ir590","Colour infrared (OG590)"], ["ir-ir720","Infrared B&W (RG715)"]
];
let BRAND_FILTERS = [];
async function filtersInit(){
  try { BRAND_FILTERS = await (await fetch("/api/filters")).json(); } catch { return; }
  buildLensSel();
  syncSliders();
}
// filterLabel names a catalogue entry by the physical filter we model, with
// the product that uses it as a compatibility note. Foveon Lab simulates the
// glass, the Wratten spectrum or the density — not a maker's process — so the
// maker's name is only where you can buy one.
function filterLabel(f){
  // The physical filter is the name; the commercial filters sold as it go in
  // brackets. Several makers sell the same filter and none publishes a curve
  // of its own, so they are one entry, not several that would render alike.
  const prods = f.products && f.products.length
    ? ` (${f.products.map(esc).join(", ")})` : "";
  const ev = f.evidence === "measured" ? "" : ` [${esc(f.evidence)}]`;
  return esc(f.physical) + prods + ev;
}
// filterMatches reports whether a catalogue entry matches a search: its
// physical name, glass or Wratten number, wavelength, maker/model, or
// evidence class.
function filterMatches(f, q){
  if (!q) return true;
  const hay = [f.physical, (f.products || []).join(" "), f.glass, f.wratten,
               f.edge ? f.edge + " nm" : "", f.stops ? f.stops + " stops" : "",
               f.evidence, f.kind].join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
// updateIRNote says, where an infrared look is chosen, whether this body's
// infrared is calibrated (the SD1/DP Merrill generation, measured on real
// full-spectrum frames) or only a model prediction. The task is to be plain
// about it, not to hide the look.
function updateIRNote(){
  const notes = [$("#irNote"), $("#irNoteLayer")].filter(Boolean);
  const isIR = (S.params?.filter || "").startsWith("ir-");
  if (!isIR){
    for (const el of notes){ el.style.display = "none"; el.textContent = ""; }
    return;
  }
  const approx = !!S.photo?.irApprox;
  const model = S.photo?.info?.CAMMODEL || S.photo?.camera || "this body";
  const body = model.replace(/^SIGMA\s+/i, "");
  const msg = approx
    ? `<b>Approximate infrared on ${esc(body)}</b> — no full-spectrum file has been measured for this sensor. This look is predicted from the silicon model and the SD1 Merrill calibration, and it assumes the IR-cut dust protector has been removed; expect colour and highlight recovery to differ from a calibrated body.`
    : `<b>Calibrated infrared</b> — the sensor's layer response was measured on full-spectrum SD1 Merrill frames (dust protector removed).`;
  for (const el of notes){ el.style.display = ""; el.innerHTML = msg; }
}

function buildLensSel(){
  const q = ($("#lensSearch")?.value || "").trim();
  const sel = $("#lensSel");
  const cur = S.params?.filter || "";
  // One entry, as an option. The active filter is always included, even when
  // it does not match the search, so the menu never misrepresents the photo.
  const opt = (value, label, title, active) =>
    `<option value="${value}" title="${esc(title || "")}"${active ? " selected" : ""}>${label}</option>`;
  const keep = f => !q || filterMatches(f, q);

  // Nine of the ten render on Kodak's measured transmittance; Wratten 47
  // keeps a logistic edge through its documented 50% cut, because the
  // compilation disagrees with itself about it. The list says which is which
  // rather than implying a measurement where there is none.
  const wrat = WRATTEN_FILTERS.filter(([v, n]) => !q || n.toLowerCase().includes(q.toLowerCase()) || v === cur);
  const wratMeas = wrat.filter(([v]) => WRATTEN_MEASURED.has(v));
  const wratApprox = wrat.filter(([v]) => !WRATTEN_MEASURED.has(v));
  let html = `<option value=""${cur === "" ? " selected" : ""}>None</option>`;
  if (wratMeas.length)
    html += `<optgroup label="Wratten (measured)">` +
      wratMeas.map(([v, n]) => opt(v, esc(n), "Kodak's measured transmittance, checked against the compilation's printed luminous transmittance", v === cur)).join("") +
      `</optgroup>`;
  if (wratApprox.length)
    html += `<optgroup label="Wratten (approximate curve)">` +
      wratApprox.map(([v, n]) => opt(v, esc(n), "Rendered on a logistic edge through the filter's documented 50% cut, not on measured transmittance", v === cur)).join("") +
      `</optgroup>`;

  // Grouped by the kind of filter, not by maker: a set of physical filters
  // first, a shopping guide second.
  const colour = BRAND_FILTERS.filter(f => f.kind === "colour" && (keep(f) || "br-" + f.id === cur));
  const groups = [...new Set(colour.map(f => f.physical.split(" · ")[0]))];
  for (const g of groups)
    html += `<optgroup label="${esc(g)}">` + colour.filter(f => f.physical.split(" · ")[0] === g)
      .map(f => opt("br-" + f.id, filterLabel(f), f.src, "br-" + f.id === cur)).join("") + `</optgroup>`;

  const ir = BRAND_FILTERS.filter(f => f.kind === "ir" && (keep(f) || "ir-" + f.id === cur));
  const irLooks = IR_LOOKS.filter(([v, n]) => !q || n.toLowerCase().includes(q.toLowerCase()) || v === cur);
  if (ir.length || irLooks.length)
    html += `<optgroup label="Full spectrum (IR filter removed)">` +
      irLooks.map(([v, n]) => opt(v, esc(n), "", v === cur)).join("") +
      ir.map(f => opt("ir-" + f.id, filterLabel(f), f.src, "ir-" + f.id === cur)).join("") +
      `</optgroup>`;
  sel.innerHTML = html;

  // Density filters live in their own rows: they cost exposure, not colour,
  // and can stack with any lens filter above.
  const nd = f => f.kind === "nd" && (keep(f) || f.id === (S.params?.nd || ""));
  $("#ndSel").innerHTML = `<option value="">None</option>` +
    BRAND_FILTERS.filter(nd).map(f =>
      opt(f.id, filterLabel(f), f.src, f.id === (S.params?.nd || ""))).join("");
  const gnd = f => f.kind === "gnd" && (keep(f) || f.id === (S.params?.gnd || ""));
  $("#gndSel").innerHTML = `<option value="">None</option>` +
    BRAND_FILTERS.filter(gnd).map(f =>
      opt(f.id, filterLabel(f), f.src, f.id === (S.params?.gnd || ""))).join("");
  syncSliders();
}

// useFilm makes the photo use a library film: its grain (a slide's RMS,
// a black-and-white film's RMS or estimate, or the one colour-negative
// scale), black and white for a black-and-white film (the grey from its
// spectral sensitivity where the library has it). The slider still scales
// the grain from here, and 0 means off.
function useFilm(f){
  S.params.film = f ? f.maker + " " + f.name : "";
  S.params.developer = ""; S.params.devTime = 0; S.params.push = 0;
  S.params.ccY = S.params.ccM = S.params.ccC = S.params.printExp = S.params.dirCouplers = 0;
  S.params.halation = 0;
  if (f) {
    // The film's own grain: RMS, the one colour-negative scale, or the
    // marked estimate. grainSet says this is a settled value, so 0 later
    // means the user turned it off rather than an old preset.
    S.params.grain = Math.round(f.grain * 2) / 2;
    S.params.grainSet = true;
    S.params.mono = !!f.bw;
  }
  syncSliders(); scheduleRender();
}
// monoTakesOver: a black-and-white film ticks Monochrome but owns the look,
// so touching the Monochrome section means the user wants SPP's mono path
// instead. The film and its grain go, Monochrome stays on, and a toast says so.
function monoTakesOver(){
  const f = S.params.film;
  // A Monochrome control does nothing in colour, so touching one turns it on.
  if (!f){ S.params.mono = true; return; }
  useFilm(null);
  S.params.grain = 0; S.params.grainSet = true; S.params.mono = true;
  toast(`${esc(f)} removed: the Monochrome section now sets the black and white.`, 6000);
}
// setMixShare sets one layer's share of the grey and gives the rest to the
// other two in their current proportion (evenly if both are 0). The renderer
// normalises the three to sum 1, so without this a lone B slider at 1 would
// render the same at any position.
function setMixShare(k, v){
  const ks = ["monoR", "monoG", "monoB"], others = ks.filter(x => x !== k);
  const curMix = effectiveMonoMix();
  const cur = others.map(x => Math.max(0, curMix[ks.indexOf(x)]));
  const sum = cur[0] + cur[1], rest = Math.max(0, 1 - v);
  S.params.monoMixSet = true;
  S.params[k] = v;
  others.forEach((x, i) => { S.params[x] = sum > 0 ? rest * cur[i] / sum : rest / 2; });
}
// filmCompare shows the photo with the current settings in the films the
// filters select: colour slides, colour negatives on each colour paper, and
// black-and-white films (each with its own developer data, no grain); a
// click uses the film. Under every tile is a 1:1 crop with that film's
// grain, so the grain can be compared too.
let FILM_CMP_SEQ = 0;
// filmCompareCropControl enables the crop selector only while the 100% view
// is open (its centre is what "where I zoomed" means) and returns the mode in
// force. The stored choice survives closing the view.
function filmCompareCropControl(){
  const sel = $("#filmCmpCrop");
  if (!sel) return "centre";
  const stored = store.get("cmpCrop", "zoom") === "centre" ? "centre" : "zoom";
  sel.disabled = !ZOOM.on;
  sel.value = ZOOM.on ? stored : "centre";
  sel.title = ZOOM.on
    ? "Where the 1:1 crops are taken from: the frame centre, or the centre of the 100% view"
    : "Open the 100% view (Z) to take the crops where you zoomed";
  return sel.value;
}
// filmCompareCropParams is the tile's settings with the grain useFilm(f)
// would set: the film's own value, grainSet, mono for a black-and-white
// film, and the tile's paper. The "No film" crop keeps the editor's own
// grain (Mono SPP grain included) as the reference.
function filmCompareCropParams(t){
  const p = {...t.params, noGrain: false};
  if (t.film){
    const f = FILMS.find(x => x.maker + " " + x.name === t.film);
    p.grain = f ? Math.round(f.grain * 2) / 2 : 0;
    p.grainSet = true;
    p.mono = !!f?.bw;
  } else {
    // The No film tile is the reference. With no film chosen it shows the
    // editor's own grain (manual or SPP Mono); while a film is in use, that
    // film's grain value belongs to the film, so the reference is clean.
    const noFilm = !S.params.film;
    p.grain = noFilm ? (S.params.grain || 0) : 0;
    p.grainSet = noFilm ? !!S.params.grainSet : true;
    p.mono = S.params.mono;
    p.monoGrainSize = noFilm ? (S.params.monoGrainSize || 0) : 0;
    p.monoGrainRough = noFilm ? (S.params.monoGrainRough ?? .5) : .5;
  }
  return p;
}
// filmCompareCrops loads the 1:1 crops one at a time in tile order, after
// every tile picture has loaded: the pictures decide when the panel opens,
// and each crop is the existing 100% window render from the cached full
// frame (a few tens of ms once that frame is developed).
function filmCompareCrops(tiles, urls, seq){
  const grid = $("#filmCmpGrid"), dpr = window.devicePixelRatio || 1;
  let i = 0;
  const next = () => {
    if (seq !== FILM_CMP_SEQ || i >= tiles.length) return;
    const k = i++;
    const img = grid.querySelector(`.grain[data-i="${k}"] img`);
    if (!img){ next(); return; }
    img.onload = () => {
      if (seq !== FILM_CMP_SEQ) return;
      img.style.width = (img.naturalWidth / dpr) + "px";
      next();
    };
    img.onerror = () => { if (seq === FILM_CMP_SEQ) next(); };
    img.src = urls[k];
  };
  next();
}
function filmCompare(){
  if (!S.photo || !S.params) return;
  const kind = $("#filmCmpKind")?.value || "colour";
  const isoMode = $("#filmCmpIso")?.value || "any";
  const curFilm = FILMS.find(f => f.maker + " " + f.name === (S.params.film || ""));
  // "Same speed" is within one stop of the film in use.
  const isoOK = f => isoMode !== "same" || !curFilm || (f.iso >= curFilm.iso / 2 && f.iso <= curFilm.iso * 2);
  const want = k => kind === "all" || kind === k;
  const w = 600, base = {...S.params, grain: 0, noGrain: true, monoGrainSize: 0, halation: 0, developer: "", devTime: 0, push: 0, ccY: 0, ccM: 0, ccC: 0, printExp: 0, dirCouplers: 0};
  const allPapers = PAPERS.filter(p => p.kind === "colour")
    .sort((a, b) => (isScanPaper(a.paper) ? 0 : 1) - (isScanPaper(b.paper) ? 0 : 1));
  // One tile per negative, printed on the paper chosen in the header (or
  // scanned, with no print at all); "both" shows every colour paper and the
  // scans side by side. With no stored choice it is the colour paper in use,
  // else the first one.
  const psel = $("#filmCmpPaper");
  const firstPrint = allPapers.find(p => !isScanPaper(p.paper));
  const inUse = allPapers.some(p => p.paper === S.params.paper) ? S.params.paper : firstPrint?.paper || "";
  let paperMode = store.get("cmpPaper", "");
  if (paperMode !== "both" && !allPapers.some(p => p.paper === paperMode)) paperMode = inUse;
  const paperLabel = p => isScanPaper(p) ? scanPaperLabel(p) : "Printed on " + p;
  if (psel){
    psel.innerHTML = allPapers.map(p => `<option value="${esc(p.paper)}">${esc(paperLabel(p.paper))}</option>`).join("") +
      (allPapers.length > 1 ? `<option value="both">Every paper and scan</option>` : "");
    psel.value = paperMode;
    psel.disabled = !want("colour") || allPapers.length < 2;
  }
  const papers = paperMode === "both" ? allPapers : allPapers.filter(p => p.paper === paperMode);
  // A black-and-white paper is used for the black-and-white tiles when one is
  // chosen; otherwise they are scans of the negative.
  const bwPaper = PAPERS.some(p => p.kind === "bw" && p.paper === S.params.paper) ? S.params.paper : "";
  const tiles = [{label: "No film", sub: "your settings, exposure matched", film: "", paper: "", mono: S.params.mono}];
  if (want("colour")) {
    for (const f of FILMS.filter(f => f.color && f.kind === "slide" && isoOK(f)))
      tiles.push({label: f.name, sub: "slide · ISO " + f.iso, film: f.maker + " " + f.name, paper: "", mono: false});
    for (const f of FILMS.filter(f => f.color && f.kind === "cn" && isoOK(f)))
      for (const p of papers) tiles.push({label: f.name,
        sub: isScanPaper(p.paper) ? scanPaperLabel(p.paper).toLowerCase() : "negative printed on " + p.paper,
        film: f.maker + " " + f.name, paper: p.paper, mono: false});
  }
  if (want("bw")) {
    // Only films with their own curve: without one the tile would be a plain
    // luminance conversion, not a rendering of that film. A film with no
    // curve is not offered in black and white at all.
    for (const f of FILMS.filter(f => f.bw && f.curve && isoOK(f)))
      tiles.push({label: f.name, sub: (f.kind === "chromo" ? "chromogenic" : "black & white") + " · ISO " + f.iso,
                  film: f.maker + " " + f.name, paper: bwPaper, mono: true});
  }
  for (const t of tiles)
    t.params = {...base, film: t.film, paper: t.paper, mono: t.film ? !!t.mono : S.params.mono};
  // The crop is the 100% window (zoomQuery's z=1 form) at 240 x 160 device
  // pixels, from the frame centre or from the centre of the 100% view.
  const seq = ++FILM_CMP_SEQ;
  const dpr = window.devicePixelRatio || 1;
  let cw = 240, ch = 160;
  const cropMode = filmCompareCropControl();
  const zx = cropMode === "zoom" ? ZOOM.cx : .5;
  const zy = cropMode === "zoom" ? ZOOM.cy : .5;
  const cur = S.params.film || "", curPaper = S.params.paper || "";
  $("#filmCmpGrid").innerHTML = tiles.map((t, i) => {
    const on = t.film === cur && (t.paper === curPaper || (!curPaper && t.paper === (t.mono ? bwPaper : papers[0]?.paper)));
    return `<div class="tile${on ? " cur" : ""}" data-i="${i}"><div class="img"><img class="pic" src="${renderURL({w, params: t.params, norm: true})}"></div>` +
      `<div class="grain" data-i="${i}"><img alt="" title="100% crop with this film's grain" style="width:${cw / dpr}px"></div>` +
      `<div class="cap">${esc(t.label)}<small>${esc(t.sub)}</small></div></div>`;
  }).join("");
  $("#filmCmpGrid").querySelectorAll(".tile").forEach(el => el.onclick = () => {
    const t = tiles[+el.dataset.i], f = FILMS.find(x => x.maker + " " + x.name === t.film);
    if (t.paper) S.params.paper = t.paper;
    useFilm(f || null);
    filmCompareClose();
  });
  // The crop fills the tile's width at one image pixel per device pixel, so
  // it never leaves a black strip beside it (the tile width is known only
  // once the grid is laid out, hence the URLs are built here).
  $("#filmCmp").classList.add("on"); // visible, so the tile has a width
  const tw = $("#filmCmpGrid .tile .img")?.clientWidth || 0;
  if (tw > 0){ cw = Math.min(800, Math.round(tw * dpr / 8) * 8); ch = Math.round(cw / 2 / 8) * 8; }
  $("#filmCmpGrid").querySelectorAll(".grain img").forEach(im => { im.style.width = cw / dpr + "px"; im.style.height = ch / dpr + "px"; });
  const cropURLs = tiles.map(t => renderURL({w: cw, params: filmCompareCropParams(t), norm: true}) +
    `&z=1&zx=${zx.toFixed(4)}&zy=${zy.toFixed(4)}&zw=${cw}&zh=${ch}`);
  // Queue the crops only after every tile picture has loaded or failed.
  const pics = [...$("#filmCmpGrid").querySelectorAll("img.pic")];
  let left = pics.length;
  const start = () => filmCompareCrops(tiles, cropURLs, seq);
  if (!left) start();
  else {
    const done = () => { if (--left === 0) start(); };
    for (const im of pics){
      if (im.complete) done();
      else { im.addEventListener("load", done, {once:true}); im.addEventListener("error", done, {once:true}); }
    }
  }
  $("#filmCmp").classList.add("on");
}
function filmCompareClose(){ FILM_CMP_SEQ++; $("#filmCmp").classList.remove("on"); $("#filmCmpGrid").innerHTML = ""; }
// FILM_FORMATS maps a film's documented sizes to the frame widths the grain
// model uses (long side, mm). A 120 or 220 roll takes any of the medium-format
// backs, so both are offered; the sheets map to their inch size.
const FILM_FORMATS = {
  "135": [[0, "35 mm (36 × 24)"]],
  "120": [[56, "Medium format 6 × 6 / 6 × 4.5"], [70, "Medium format 6 × 7"]],
  "220": [[56, "Medium format 6 × 6 / 6 × 4.5"], [70, "Medium format 6 × 7"]],
  "4x5": [[127, "Large format 4 × 5 in"]],
  "8x10": [[254, "Large format 8 × 10 in"]],
};
// syncFormats offers only the sizes the selected film was sold in. A film
// whose data sheet has not been read offers 35 mm alone and says so, rather
// than letting a format the stock was never made in choose its grain.
function syncFormats(f){
  const sel = $("#filmWidth"), note = $("#filmFormatNote");
  const sizes = f && f.formats && f.formats.length ? f.formats : ["135"];
  const opts = [];
  for (const s of sizes) for (const o of (FILM_FORMATS[s] || [])) if (!opts.some(x => x[0] === o[0])) opts.push(o);
  opts.sort((a, b) => a[0] - b[0]);
  const sig = opts.map(o => o[0]).join(",");
  if (sel.dataset.sig !== sig){
    sel.innerHTML = opts.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join("");
    sel.dataset.sig = sig;
  }
  const want = String(S.params?.filmWidth || 0);
  if (!opts.some(o => String(o[0]) === want) && S.params){
    // The chosen size is not one this film came in: fall back to the
    // smallest size it did come in. That is 35 mm (0) for almost every
    // stock, but a sheet-only film has no 35 mm at all.
    const first = opts.length ? String(opts[0][0]) : "0";
    S.params.filmWidth = Number(first);
    sel.value = first;
  } else {
    sel.value = want;
  }
  note.textContent = f
    ? (f.formats && f.formats.length
        ? `${sizes.join(", ")}: from the film's data sheet`
        : "sizes not verified for this film; 35 mm shown")
    : "";
}
function syncFilm(){
  const i = FILMS.findIndex(f => f.maker + " " + f.name === S.params?.film);
  $("#filmStock").value = i >= 0 ? String(i) : "";
  const f = FILMS[i];
  $("#filmCmpBtn").style.display = S.photo?.kind === "x3f" ? "" : "none";
  const src = f && f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.src)}</a>` : f ? esc(f.src) : "";
  const grain = f ? (f.kind === "cn"
    ? `G ${f.grain.toFixed(1)} (a rendered look on a screen, not the published negative number; estimated on one colour-negative scale from ISO and class; ${f.rms ? "published RMS " + f.rms : f.pgi ? "published PGI " + f.pgi : "no published number"})`
    : f.rms ? `RMS ${f.rms} (${esc(f.kind === "slide" ? "on the slide" : "on the negative, ×2.3 on the print")})`
    : f.pgi ? `PGI ${f.pgi} (Kodak print-grain scale, converted — not RMS)`
    : f.grain_estimated ? `grain ${f.grain.toFixed(1)} (estimated${f.rms_note ? ": " + esc(f.rms_note) : ""})` : "") : "";
  $("#filmSrc").title = f?.grain_note || "";
  $("#filmSrc").innerHTML = f ? (grain ? grain + " · " : "") + src
    + (f.bw ? (f.mono ? ` · black and white through its spectral sensitivity (${esc(f.spectral_src)})` : " · black and white") : "")
    + (f.approximate ? " · <b>approximate</b>: the photo has no infrared, so the film's infrared layer is estimated from visible light" : "") : "";
  // A preset named after a film was made to look like it: offer the
  // real film's own rendering on top.
  const p = current(), link = p && p.film && p.film !== S.params?.film ? FILMS.find(x => x.maker + " " + x.name === p.film) : null;
  const box = $("#filmLink");
  if (link){
    box.innerHTML = `This preset was made to look like <b>${esc(link.name)}</b>. <button id="useLinked">Use the real film</button>`;
    $("#useLinked").onclick = () => useFilm(link);
    box.style.display = "";
  } else box.style.display = "none";
  syncFormats(f);
  syncDev(f);
  paintGradeBank();
}
// pushTime: the sheet's time for pushing push stops (render.PushTime).
function pushTime(d, push){
  const pts = [[0, d.time], ...Object.entries(d.push || {}).map(([k, t]) => [+k, t]).filter(([k]) => k)].sort((a, b) => a[0] - b[0]);
  if (push <= pts[0][0]) return pts[0][1];
  if (push >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  let i = 1; while (pts[i][0] < push) i++;
  return pts[i-1][1] + (push - pts[i-1][0]) / (pts[i][0] - pts[i-1][0]) * (pts[i][1] - pts[i-1][1]);
}
function fmtMin(t){ const m = Math.floor(t + 1e-6), s = Math.round((t - m) * 60); return s ? `${m}:${String(s).padStart(2, "0")} min` : `${m} min`; }
// gcdNum and snapPush keep push on a stop the film's data sheet lists.
const gcdNum = (a, b) => b ? gcdNum(b, a % b) : a;
function snapPush(v){
  const el = $("#push"), stops = (el.dataset.stops || "").split(",").filter(Boolean).map(Number);
  if (!stops.length) return v;
  let best = stops[0];
  for (const s of stops) if (Math.abs(s - v) < Math.abs(best - v)) best = s;
  return best;
}
// syncDev shows the development controls of a film with a characteristic
// curve: its data sheet's developers, time and push.
// syncPaper fills the Paper menu with the papers of a kind ("bw" with a
// scan option and grades; "colour": the negative's scan first, then the
// colour papers, the first paper the default for an old edit that has none).
function isScanPaper(p){
  return p === "scan" || p === "scan-frontier" || p === "scan-noritsu";
}
function scanPaperLabel(p){
  if (p === "scan-frontier") return "Lab scan (Frontier)";
  if (p === "scan-noritsu") return "Lab scan (Noritsu)";
  return "None (neutral scan)";
}
function syncPaper(kind){
  const sel = $("#paperSel"), list = PAPERS.filter(p => p.kind === kind);
  // The colour scans sit first (a photographer who wants a lab scan finds them
  // immediately); the library's first real paper stays the default when the
  // params carry no paper at all, so old edits keep printing.
  const ordered = kind === "colour"
    ? [...list.filter(p => isScanPaper(p.paper)), ...list.filter(p => !isScanPaper(p.paper))]
    : list;
  if (sel.dataset.kind !== kind){
    sel.innerHTML = (kind === "bw" ? `<option value="">None (scan)</option>` : "") +
      ordered.map(p => `<option value="${esc(p.paper)}" title="${esc(p.src)}">${isScanPaper(p.paper) ? scanPaperLabel(p.paper) : esc(p.paper)}</option>`).join("");
    sel.dataset.kind = kind;
    $("#paperRow").title = PAPER_TIP[kind];
  }
  const paper = list.find(x => x.paper === S.params.paper) ||
    (kind === "colour" ? list.find(x => !isScanPaper(x.paper)) : null);
  const scan = kind === "colour" && paper && isScanPaper(paper.paper);
  // DIR couplers apply to colour negatives (both prints and scans).
  $("#dirRow").style.display = kind === "colour" ? "" : "none";
  if (kind === "colour"){
    const dv = Math.round((S.params.dirCouplers || 0) * 100);
    $("#dirCouplers").value = dv;
    $("#dirCouplersVal").textContent = dv + "%";
  }
  // A scan has no enlarger and no paper: the filtration and print exposure
  // rows mean nothing, so they are hidden rather than silently ignored.
  $("#cprintRows").style.display = kind === "colour" && !scan ? "" : "none";
  if (kind === "colour"){
    for (const [k, c] of [["ccY", "Y"], ["ccM", "M"], ["ccC", "C"]]){
      const v = S.params[k] || 0;
      $("#" + k).value = v; $("#" + k + "Val").textContent = v ? `${v > 0 ? "+" : "−"}${Math.abs(v)} ${c}` : "0";
    }
    const e = Math.round((S.params.printExp || 0) * 6);
    $("#printExp").value = e / 6;
    const a = Math.abs(e), w = Math.floor(a / 6), r = a % 6, fr = ["", "1/6", "1/3", "1/2", "2/3", "5/6"][r];
    $("#printExpVal").textContent = e ? `${e > 0 ? "+" : "−"}${[w || "", fr].filter(Boolean).join(" ")} stop${a > 6 ? "s" : ""} (${e > 0 ? "darker" : "lighter"})` : "0";
  }
  sel.value = paper ? paper.paper : "";
  const grades = kind === "bw" && paper;
  $("#gradeSel").innerHTML = grades ? ["00","0","1","2","3","4","5"].map(g => `<option value="${g}">${g}</option>`).join("") : "";
  $("#gradeSel").style.display = grades ? "" : "none";
  if (grades) $("#gradeSel").value = S.params.grade || "2";
  $("#paperSrc").innerHTML = !paper ? "" :
    paper.url ? `(<a href="${esc(paper.url)}" target="_blank" rel="noopener" title="${esc(paper.src)}">data sheet</a>)` :
    `(<span title="${esc(paper.src)}">scan</span>)`;
}
const PAPER_TIP = {
  bw: "The print: the enlarger's light through the negative onto a printing paper, at a contrast grade. The printer exposes so that the negative's mid-grey prints mid-grey; the paper's curve sets how the highlights roll off and how deep the blacks go (its D-max). None = a scan of the negative.",
  colour: "The print: a 3200 K enlarger lamp through the negative (its orange mask too) onto colour paper. The filtration is set so the negative's grey prints neutral 18% grey; the paper's own layers, curves and dyes make the print, seen in daylight. None (scan) reads the negative's densities, takes off its orange mask (its own D-min), and inverts each layer with per-channel black and white points and a gentle scan tone — flatter than a print, as a scan is."};
function syncDev(f){
  // Black-and-white negatives with a curve: developer, time, push, and
  // B&W papers. Colour negatives: colour papers and the maker's published
  // push families (the EI 800/1600/3200 curves of Portra 800, say).
  // Slides: nothing to print.
  const cn = !!(f && f.color && f.kind === "cn"), c = f && !f.color && f.curve;
  $("#filmDev").style.display = c || cn ? "" : "none";
  $("#devRows").style.display = c ? "" : "none";
  const psl = $("#push");
  if (cn){
    syncPaper("colour");
    const fams = (f.push || []).slice().sort((a, b) => a.stops - b.stops);
    const pushStops = [0, ...fams.map(x => x.stops)].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
    psl.dataset.stops = pushStops.join(",");
    psl.disabled = pushStops.length < 2;
    psl.min = pushStops[0]; psl.max = pushStops[pushStops.length - 1]; psl.step = 1;
    const push = snapPush(S.params.push || 0), fam = fams.find(x => x.stops === push);
    S.params.push = push;
    psl.value = push;
    const ei = fam ? fam.ei : f.iso;
    $("#pushVal").textContent = push
      ? `EI ${ei} (${push > 0 ? "+" : "−"}${Math.abs(push)} stop${Math.abs(push) === 1 ? "" : "s"})`
      : `EI ${ei} (box speed)`;
    $("#pushVal").title = fam ? fam.src : "";
    $("#pushRow").style.display = pushStops.length > 1 ? "" : "none";
    return;
  }
  $("#pushRow").style.display = "";
  if (!c) return;
  const sel = $("#devSel");
  if (sel.dataset.film !== f.name){
    sel.innerHTML = c.developers.map(d => `<option value="${esc(d.name)}"${d.src ? ` title="${esc(d.src)}"` : ""}>${esc(d.name)} · ${fmtMin(d.time)} · EI ${d.ei}${d.src ? " †" : ""}</option>`).join("");
    sel.dataset.film = f.name;
  }
  const d = c.developers.find(x => x.name === S.params.developer) || c.developers[0];
  sel.value = d.name;
  $("#devSrc").innerHTML = `(<a href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.src)}">data sheet</a>${d.src ? ` <span title="${esc(d.src)}">ⓘ</span>` : ""})`;
  // Push: only the stops the film's data sheet lists (0 = box speed).
  const pushStops = [0, ...Object.keys(d.push || {}).map(Number)].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  psl.dataset.stops = pushStops.join(",");
  psl.disabled = pushStops.length < 2;
  psl.min = pushStops[0]; psl.max = pushStops[pushStops.length - 1];
  let pstep = 0;
  for (let i = 1; i < pushStops.length; i++) pstep = pstep ? gcdNum(pstep, pushStops[i] - pushStops[i - 1]) : pushStops[i] - pushStops[i - 1];
  psl.step = pstep > 0 ? pstep : 1;
  const push = snapPush(S.params.push || 0), auto = pushTime(d, push), t = S.params.devTime || auto;
  S.params.push = push;
  const tm = $("#devTime");
  tm.min = d.t[0]; tm.max = d.t[d.t.length - 1]; tm.value = t;
  $("#devTimeVal").textContent = `${fmtMin(t)}${S.params.devTime ? "" : auto !== d.time ? " (push time)" : " (standard)"}`;
  $("#push").value = push;
  syncPaper("bw");
  const stops = Math.round(push * 3);
  const a = Math.abs(stops), whole = Math.floor(a / 3), rem = a % 3;
  const ps = stops === 0 ? "box" : (stops > 0 ? "+" : "−") + [whole || "", rem ? rem + "/3" : ""].filter(Boolean).join(" ");
  $("#pushVal").textContent = `EI ${Math.round(d.ei * Math.pow(2, push))} (${ps})`;
}

// photoFreshMix is the Color Mixer SPP opens this photo with, as resolved
// from its X3F header by the server. A file without the field falls back to
// SPP's equal thirds; the server includes that fallback too.
function photoFreshMix(){
  const m = S.photo?.monoFresh;
  if (Array.isArray(m) && m.length === 3 && m.every(v => Number.isFinite(v) && v >= 0)){
    const sum = m[0] + m[1] + m[2];
    if (sum > 1e-9) return [m[0]/sum, m[1]/sum, m[2]/sum];
  }
  return [1/3, 1/3, 1/3];
}
// effectiveMonoMix is what the sliders show and the renderer uses: the
// preset's explicit mixer when there is one, else this photo's fresh-open one.
function effectiveMonoMix(){
  if (S.params?.monoMixSet){
    const m = [S.params.monoR || 0, S.params.monoG || 0, S.params.monoB || 0];
    const sum = m[0] + m[1] + m[2];
    if (m.every(v => v >= 0) && sum > 1e-9) return m.map(v => v/sum);
  }
  return photoFreshMix();
}

function syncSliders(){
  // With no photo open there is nothing to show: filtersInit runs before the
  // first photo and used to reach this with S.params still null.
  if (!S.params) return;
  const shownMix = effectiveMonoMix(), mixKey = {monoR:0, monoG:1, monoB:2};
  for (const row of document.querySelectorAll("#panel .row[data-k]")){
    const k = row.dataset.k;
    let v = S.params[k] ?? NEUTRAL[k];
    // An unset mixer is not the old hardcoded B: show the mix this photo's
    // header stores (or SPP's equal-thirds fallback for a header without one).
    if (k in mixKey && !S.params.monoMixSet) v = shownMix[mixKey[k]];
    row.querySelector("input").value = v;
    const three = k === "r" || k === "g" || k === "b" || k === "monoR" || k === "monoG" || k === "monoB";
    // Detail reads as a share of Sigma Photo Pro's sharpening: 100% is what SPP does.
    row.querySelector("b").textContent = k === "sppDetail" ? Math.round((1 + v) * 100) + "%"
      : three ? v.toFixed(3) : (v > 0 ? "+" : "") + v.toFixed(2);
    const mixUnchanged = k in mixKey && !S.params.monoMixSet;
    row.classList.toggle("changed", !mixUnchanged && Math.abs(v - S.base[k]) > 1e-9);
  }
  $("#mono").checked = !!S.params.mono;
  $("#maxDetail").checked = !!S.params.maxDetail;
  $("#maxDetailRow").classList.toggle("changed", !!S.params.maxDetail !== !!S.base.maxDetail);
  $("#maxDetailRow").style.display = S.photo && S.photo.kind === "x3f" ? "" : "none";
  // SPP's Monochrome tab. A film owns the look: its curve and grain replace
  // this section, so its controls are turned off rather than silently mixed.
  const filmOn = !!S.params.film;
  $("#monoTone").value = S.params.monoTone || "";
  const sgOn = !!S.params.mono && !filmOn && (S.params.monoGrainSize || 0) > 0;
  // Radius shapes the shading and roughness the grain; each does nothing
  // while its partner is at 0, so say so instead of looking broken.
  for (const [k, on, why] of [["monoShadeRadius", (S.params.monoShadeAmount || 0) > 0, "Shading amount"], ["monoGrainRough", (S.params.monoGrainSize || 0) > 0, "Grain size"]]){
    const row = document.querySelector(`#panel .row[data-k="${k}"]`);
    row.classList.toggle("idle", !on);
    row.title = on ? "" : `No effect while ${why} is 0.`;
  }
  const fresh = photoFreshMix(), freshText = fresh.map(v => v.toFixed(3)).join("/");
  $("#monoSPPMix").title = `SPP's state on a fresh open of this photo: ${freshText}.`;
  $("#monoNote").innerHTML = filmOn
    ? "A film is chosen: its own curve, toning and grain replace this section. Change anything here to drop the film and use SPP's Monochrome instead."
    : S.params.mono
      ? `Starts as SPP does on this photo's fresh open: ${freshText}. SPP's Reset button is .33/.33/.34 (equal layers), and the same button restores the photo's own mix.<br>Not carried into an SPP XML: SPP has no fields for these values beyond Mono.`
      : "Tick Monochrome to use SPP's mixer, toning, shading and grain. A film in Film &amp; Darkroom overrides this section.";
  const lf = [S.params.layerBottom || 0, S.params.layerMiddle || 0, S.params.layerTop || 0];
  const zero = lf.every(x => Math.abs(x) < 1e-9);
  const mix = Object.keys(LAYER_MIX).find(k => LAYER_MIX[k].every((x, i) => Math.abs(x - lf[i]) < 1e-9));
  const isIR = (S.params.filter || "").startsWith("ir-"), colour = COLOUR_FILTERS.has(S.params.filter) || (S.params.filter || "").startsWith("br-");
  $("#lensSel").value = colour || isIR ? S.params.filter : "";
  $("#layerPreset").value = zero && (!S.params.filter || colour) ? "" : S.params.filter && !colour && zero ? "lens:" + S.params.filter : !S.params.filter && mix ? "mix:" + mix : "custom";
  // Density filters: their own rows, and the transition's geometry.
  $("#ndSel").value = S.params.nd || "";
  $("#ndMetered").checked = !!S.params.ndMetered;
  $("#ndMetered").disabled = !S.params.nd;
  const ndf = BRAND_FILTERS.find(f => f.id === S.params.nd);
  $("#ndNote").textContent = ndf ? `(${ndf.stops} stops · ${ndf.stops ? Math.round(Math.pow(2, ndf.stops)) : 1}× the exposure time)` : "";
  $("#gndSel").value = S.params.gnd || "";
  const gndf = BRAND_FILTERS.find(f => f.id === S.params.gnd);
  $("#gndCtl").style.display = gndf ? "" : "none";
  $("#gndNote").textContent = gndf ? `(${gndf.stops} stops · darkens one side of the frame)` : "";
  $("#gndAngle").value = S.params.gndAngle || 0;
  $("#gndAngleVal").textContent = (S.params.gndAngle || 0) + "°";
  $("#gndPos").value = Math.round((S.params.gndPos || 0) * 100);
  const gp = Math.round((S.params.gndPos || 0) * 100);
  $("#gndPosVal").textContent = gp === 0 ? "centre" : (gp > 0 ? "+" : "−") + Math.abs(gp) + "%";
  $("#gndSoft").value = S.params.gndSoft ?? 0.5;
  $("#gndSoftVal").textContent = Math.round((S.params.gndSoft ?? 0.5) * 100) + "%";
  const grainRow = document.querySelector('#panel .row[data-k="grain"]');
  if (grainRow){
    // A film sets the base grain; the slider still scales it. Only a photo
    // with no film is a free-hand RMS.
    grainRow.querySelector("input").disabled = sgOn;
    grainRow.classList.remove("locked");
  }
  syncFilm();
  for (const [g, keys] of Object.entries(GROUPS)){
    const ch = keys.some(k => {
      if (k.startsWith("curve") || k === "hsl") return JSON.stringify(S.params[k] || null) !== JSON.stringify(S.base[k] || null);
      return typeof NEUTRAL[k] === "string" || typeof NEUTRAL[k] === "boolean"
        ? (S.params[k] || "") !== (S.base[k] || "") : Math.abs((S.params[k] ?? NEUTRAL[k]) - (S.base[k] ?? NEUTRAL[k])) > 1e-9;
    });
    document.querySelector(`#panel .grp[data-g="${g}"]`)?.classList.toggle("changed", ch);
  }
  const m = S.params.colorMode;
  $("#mode").value = [4,6,7].includes(m) ? m : 0;
  $("#modeNote").textContent = [4,6,7].includes(m) ? "" : `(code ${m})`;
  $("#wbNote").textContent = `WhiteBalance ${S.params.whiteBalance} · ColorTemp ${S.params.colorTemp || "none"} (saved with the preset, not used in the preview)`;
  updateIRNote();
  paintAllFaders();
  syncSignalFlow();
  drawCurveUI();
  drawWheels();
  syncHSL();
}

function current(){ return S.idx >= 0 ? S.list[S.idx] : null; }
function dirty(){ return Object.keys(NEUTRAL).some(k => {
  if (k.startsWith("curve") || k === "hsl") return JSON.stringify(S.params[k] || null) !== JSON.stringify(S.base[k] || null);
  return typeof NEUTRAL[k] === "string" ? (S.params[k] || "") !== (S.base[k] || "") : Math.abs(S.params[k] - S.base[k]) > 1e-9;
}); }

// ---------- Interactive Tone Curve UI ----------
const CURVE_UI = {ch: "curveL", drag: -1};
const CURVE_COLS = {curveL: "#f0b342", curveR: "#f05d5e", curveG: "#48d597", curveB: "#4aa3ff"};
function curvePtsOf(ch){
  const pts = S.params?.[ch];
  return (Array.isArray(pts) && pts.length >= 2) ? pts : [{x: 0, y: 0}, {x: 1, y: 1}];
}
function evalMonotoneCurve(pts){
  const p = pts.slice().sort((a, b) => a.x - b.x);
  const n = p.length, h = [], d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++){ h[i] = Math.max(1e-4, p[i+1].x - p[i].x); d[i] = (p[i+1].y - p[i].y) / h[i]; }
  m[0] = d[0]; m[n-1] = d[n-2];
  for (let i = 1; i < n - 1; i++){
    if (d[i-1] * d[i] <= 0) m[i] = 0;
    else { const w1 = 2*h[i] + h[i-1], w2 = h[i] + 2*h[i-1]; m[i] = (w1 + w2) / (w1/d[i-1] + w2/d[i]); }
  }
  for (let i = 0; i < n - 1; i++){
    if (Math.abs(d[i]) < 1e-9){ m[i] = m[i+1] = 0; continue; }
    const a = m[i]/d[i], b = m[i+1]/d[i], s = Math.hypot(a, b);
    if (s > 3){ const t = 3/s; m[i] = t*a*d[i]; m[i+1] = t*b*d[i]; }
  }
  const out = new Float32Array(256);
  let seg = 0;
  for (let i = 0; i < 256; i++){
    const x = i / 255;
    let y;
    if (x <= p[0].x) y = p[0].y;
    else if (x >= p[n-1].x) y = p[n-1].y;
    else {
      while (seg < n - 2 && x > p[seg+1].x) seg++;
      const t = (x - p[seg].x) / h[seg], t2 = t*t, t3 = t2*t;
      y = (2*t3-3*t2+1)*p[seg].y + (t3-2*t2+t)*h[seg]*m[seg] + (-2*t3+3*t2)*p[seg+1].y + (t3-t2)*h[seg]*m[seg+1];
    }
    out[i] = Math.max(0, Math.min(1, y));
  }
  return out;
}
function drawCurveUI(){
  const cv = $("#curveCv");
  if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.max(256, Math.round((cv.clientWidth || 256) * dpr));
  const ch = Math.max(168, Math.round((cv.clientHeight || 168) * dpr));
  if (cv.width !== cw || cv.height !== ch){ cv.width = cw; cv.height = ch; }
  const c = cv.getContext("2d");
  c.clearRect(0, 0, cw, ch);
  // Subtle histogram backdrop
  if (typeof SCOPE_BUF !== "undefined" && SCOPE_BUF?.hist){
    const histIdx = {curveL: 3, curveR: 0, curveG: 1, curveB: 2}[CURVE_UI.ch] ?? 3;
    const h = SCOPE_BUF.hist[histIdx];
    let top = 1;
    for (let i = 2; i < 254; i++) top = Math.max(top, h[i]);
    c.fillStyle = "rgba(180,195,220,.11)";
    c.beginPath(); c.moveTo(0, ch);
    for (let i = 0; i < 256; i++) c.lineTo(i * cw / 255, ch - Math.min(ch * 0.9, ch * 0.9 * h[i] / top));
    c.lineTo(cw, ch); c.closePath(); c.fill();
  }
  // 4x4 grid + diagonal
  c.strokeStyle = "rgba(255,255,255,.07)"; c.lineWidth = 1;
  c.beginPath();
  for (let i = 1; i < 4; i++){
    const x = Math.round(cw * i / 4) + 0.5, y = Math.round(ch * i / 4) + 0.5;
    c.moveTo(x, 0); c.lineTo(x, ch); c.moveTo(0, y); c.lineTo(cw, y);
  }
  c.moveTo(0, ch); c.lineTo(cw, 0);
  c.stroke();
  // Draw inactive channels dimmed, active channel bright
  for (const k of ["curveR", "curveG", "curveB", "curveL"]){
    const active = k === CURVE_UI.ch;
    if (!active && !(S.params?.[k]?.length >= 2)) continue;
    const lut = evalMonotoneCurve(curvePtsOf(k));
    c.strokeStyle = CURVE_COLS[k];
    c.globalAlpha = active ? 1 : 0.32;
    c.lineWidth = active ? 2 * dpr : 1.2 * dpr;
    c.beginPath();
    for (let i = 0; i < 256; i++){
      const x = i * cw / 255, y = (1 - lut[i]) * ch;
      if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
  // Control points for active channel
  const pts = curvePtsOf(CURVE_UI.ch);
  for (let i = 0; i < pts.length; i++){
    const px = pts[i].x * cw, py = (1 - pts[i].y) * ch;
    c.beginPath(); c.arc(px, py, (i === CURVE_UI.drag ? 5.5 : 4.2) * dpr, 0, Math.PI * 2);
    c.fillStyle = "#090b0f"; c.fill();
    c.lineWidth = 2 * dpr; c.strokeStyle = CURVE_COLS[CURVE_UI.ch]; c.stroke();
  }
}
function curveInit(){
  const cv = $("#curveCv");
  if (!cv) return;
  document.querySelectorAll(".curveHead .cTab").forEach(b => {
    b.onclick = () => {
      CURVE_UI.ch = b.dataset.ch;
      document.querySelectorAll(".curveHead .cTab").forEach(x => x.classList.toggle("on", x === b));
      drawCurveUI();
    };
  });
  const setPts = pts => {
    if (!S.params) return;
    S.params[CURVE_UI.ch] = pts;
    syncSliders(); scheduleRender();
  };
  $("#curveReset").onclick = () => setPts(null);
  $("#curveSCurve").onclick = () => setPts([{x:0,y:0},{x:0.25,y:0.20},{x:0.5,y:0.5},{x:0.75,y:0.80},{x:1,y:1}]);
  $("#curveMatte").onclick = () => setPts([{x:0,y:0.07},{x:0.25,y:0.24},{x:0.75,y:0.78},{x:1,y:0.96}]);
  const ptAt = e => {
    const r = cv.getBoundingClientRect();
    return {x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
            y: Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))};
  };
  const findHit = (pts, p) => {
    let best = -1, bd = 0.065;
    pts.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd){ bd = d; best = i; } });
    return best;
  };
  cv.addEventListener("mousedown", e => {
    if (!S.params) return;
    const p = ptAt(e);
    let pts = curvePtsOf(CURVE_UI.ch).map(q => ({x: q.x, y: q.y}));
    const hit = findHit(pts, p);
    if (e.button === 2){
      if (hit > 0 && hit < pts.length - 1){ pts.splice(hit, 1); setPts(pts); }
      return;
    }
    if (hit >= 0){
      CURVE_UI.drag = hit;
    } else if (pts.length < 16){
      pts.push(p);
      pts.sort((a, b) => a.x - b.x);
      CURVE_UI.drag = pts.indexOf(p);
      setPts(pts);
    }
  });
  cv.addEventListener("contextmenu", e => e.preventDefault());
  cv.addEventListener("dblclick", e => {
    if (!S.params) return;
    let pts = curvePtsOf(CURVE_UI.ch).map(q => ({x: q.x, y: q.y}));
    const hit = findHit(pts, ptAt(e));
    if (hit > 0 && hit < pts.length - 1){ pts.splice(hit, 1); setPts(pts); }
  });
  window.addEventListener("mousemove", e => {
    if (CURVE_UI.drag < 0 || !S.params) return;
    const p = ptAt(e);
    let pts = curvePtsOf(CURVE_UI.ch).map(q => ({x: q.x, y: q.y}));
    const i = CURVE_UI.drag;
    if (i < 0 || i >= pts.length) return;
    if (i === 0) p.x = Math.min(pts[1].x - 0.02, p.x);
    else if (i === pts.length - 1) p.x = Math.max(pts[i-1].x + 0.02, p.x);
    else p.x = Math.max(pts[i-1].x + 0.02, Math.min(pts[i+1].x - 0.02, p.x));
    pts[i] = {x: +p.x.toFixed(4), y: +p.y.toFixed(4)};
    S.params[CURVE_UI.ch] = pts;
    drawCurveUI(); scheduleRender();
  });
  window.addEventListener("mouseup", () => {
    if (CURVE_UI.drag >= 0){ CURVE_UI.drag = -1; syncSliders(); }
  });
}

// ---------- Tactile Split-Toning Colour Wheels ----------
function drawOneWheel(id, hueKey, satKey){
  const cv = $("#" + id);
  if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1), sz = Math.round(104 * dpr);
  if (cv.width !== sz || cv.height !== sz){ cv.width = sz; cv.height = sz; }
  const c = cv.getContext("2d"), r = sz / 2 - 2 * dpr, cx = sz / 2, cy = sz / 2;
  c.clearRect(0, 0, sz, sz);
  // Conic colour wheel + radial desaturation toward centre
  for (let a = 0; a < 360; a += 2){
    const t0 = (a - 1) * Math.PI / 180, t1 = (a + 2) * Math.PI / 180;
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, "#1c2029");
    g.addColorStop(1, `hsl(${a},78%,52%)`);
    c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, r, t0, t1); c.closePath();
    c.fillStyle = g; c.fill();
  }
  c.strokeStyle = "rgba(255,255,255,.14)"; c.lineWidth = 1;
  c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
  c.beginPath(); c.moveTo(cx - 5*dpr, cy); c.lineTo(cx + 5*dpr, cy); c.moveTo(cx, cy - 5*dpr); c.lineTo(cx, cy + 5*dpr); c.stroke();
  const hue = S.params?.[hueKey] || 0, sat = S.params?.[satKey] || 0;
  const rad = hue * Math.PI / 180;
  const px = cx + Math.cos(rad) * sat * r, py = cy + Math.sin(rad) * sat * r;
  c.beginPath(); c.arc(px, py, 5 * dpr, 0, Math.PI * 2);
  c.fillStyle = "#090b0f"; c.fill();
  c.lineWidth = 2 * dpr; c.strokeStyle = sat > 0.01 ? "#f0b342" : "#9aa3b5"; c.stroke();
}
function drawWheels(){
  drawOneWheel("wheelShadow", "splitShadowHue", "splitShadowSat");
  drawOneWheel("wheelHigh", "splitHighHue", "splitHighSat");
}
function wheelsInit(){
  for (const [id, hk, sk] of [["wheelShadow", "splitShadowHue", "splitShadowSat"], ["wheelHigh", "splitHighHue", "splitHighSat"]]){
    const cv = $("#" + id);
    if (!cv) continue;
    let down = false;
    const update = e => {
      if (!S.params) return;
      const r = cv.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      let hue = Math.atan2(dy, dx) * 180 / Math.PI;
      if (hue < 0) hue += 360;
      const sat = Math.min(1, Math.hypot(dx, dy));
      S.params[hk] = Math.round(hue);
      S.params[sk] = +sat.toFixed(2);
      syncSliders(); scheduleRender();
    };
    cv.addEventListener("mousedown", e => { down = true; update(e); });
    window.addEventListener("mousemove", e => { if (down) update(e); });
    window.addEventListener("mouseup", () => { down = false; });
    cv.addEventListener("dblclick", () => { if (!S.params) return; S.params[sk] = 0; syncSliders(); scheduleRender(); });
  }
}

// ---------- 8-Band HSL Colour Editor ----------
const HSL_BANDS = [
  ["R", "Red", "#e84a4a"],
  ["O", "Orange", "#f08c38"],
  ["Y", "Yellow", "#e8cf42"],
  ["G", "Green", "#49c96b"],
  ["A", "Aqua", "#38c6d4"],
  ["B", "Blue", "#4a86f0"],
  ["P", "Purple", "#9b64f0"],
  ["M", "Magenta", "#e056b0"],
];
let HSL_BAND = 0;
function hslObj(){
  const o = S.params?.hsl;
  return {
    h: o?.h ? o.h.slice(0, 8) : Array(8).fill(0),
    s: o?.s ? o.s.slice(0, 8) : Array(8).fill(0),
    l: o?.l ? o.l.slice(0, 8) : Array(8).fill(0),
  };
}
function hslSet(ch, val){
  if (!S.params) return;
  const o = hslObj();
  o[ch][HSL_BAND] = +val;
  const any = o.h.some(v => Math.abs(v) > 1e-6) || o.s.some(v => Math.abs(v) > 1e-6) || o.l.some(v => Math.abs(v) > 1e-6);
  S.params.hsl = any ? o : null;
  syncSliders(); scheduleRender();
}
function syncHSL(){
  const box = $("#hslBands");
  if (!box) return;
  const o = hslObj();
  box.querySelectorAll(".hslBand").forEach((b, i) => {
    b.classList.toggle("on", i === HSL_BAND);
    b.classList.toggle("mod", Math.abs(o.h[i]) > 1e-6 || Math.abs(o.s[i]) > 1e-6 || Math.abs(o.l[i]) > 1e-6);
  });
  const h = o.h[HSL_BAND] || 0, s = o.s[HSL_BAND] || 0, l = o.l[HSL_BAND] || 0;
  const col = HSL_BANDS[HSL_BAND][2];
  for (const [id, v, txt] of [
    ["hslH", h, (h > 0 ? "+" : "") + Math.round(h * 30) + "°"],
    ["hslS", s, (s > 0 ? "+" : "") + Math.round(s * 100) + "%"],
    ["hslL", l, (l > 0 ? "+" : "") + Math.round(l * 100) + "%"],
  ]){
    const inp = $("#" + id);
    if (!inp) continue;
    inp.dataset.col = col;
    inp.value = v;
    $("#" + id + "Val").textContent = txt;
    paintFader(inp);
  }
}
function hslInit(){
  const box = $("#hslBands");
  if (!box) return;
  box.innerHTML = HSL_BANDS.map(([short, name, col], i) =>
    `<button class="hslBand${i === 0 ? " on" : ""}" data-bi="${i}" style="--bc:${col}" title="${name} band"><i></i><span>${short}</span></button>`
  ).join("");
  box.querySelectorAll(".hslBand").forEach(b => {
    b.onclick = () => { HSL_BAND = +b.dataset.bi; syncHSL(); };
  });
  for (const [id, ch] of [["hslH", "h"], ["hslS", "s"], ["hslL", "l"]]){
    const inp = $("#" + id);
    if (!inp) continue;
    inp.oninput = () => hslSet(ch, +inp.value);
    inp.ondblclick = () => hslSet(ch, 0);
    inp.onchange = () => inp.blur();
  }
  $("#hslResetBand").onclick = () => {
    if (!S.params) return;
    const o = hslObj();
    o.h[HSL_BAND] = 0; o.s[HSL_BAND] = 0; o.l[HSL_BAND] = 0;
    const any = o.h.some(v => Math.abs(v) > 1e-6) || o.s.some(v => Math.abs(v) > 1e-6) || o.l.some(v => Math.abs(v) > 1e-6);
    S.params.hsl = any ? o : null;
    syncSliders(); scheduleRender();
  };
  $("#hslResetAll").onclick = () => {
    if (!S.params) return;
    S.params.hsl = null;
    syncSliders(); scheduleRender();
  };
  syncHSL();
}

// The app opens in the editor on the neutral development (what Sigma Photo
// Pro would show), not on the grid of looks: a newcomer wants to see and
// adjust the photo first. The grid is one click away, and whichever of the
// two views was used last is where the next start opens ("view" in the
// store; "edit" until the user goes to the grid).
//
// noRender: only switch the view. selectPhoto renders once the photo is set
// (the start-up path), so the picture is not developed twice.
function openDetail(i, noRender){
  store.set("view", "edit");
  S.idx = i;
  const p = current();
  S.base = {...NEUTRAL, ...(p ? p.params : {})};
  S.params = {...S.base};
  $("#pName").textContent = p ? p.name : (i === -2 ? "Original (camera JPEG)" : "Neutral");
  $("#pSrc").textContent = p && p.params?.maxDetail
    ? "Max Detail develops the raw sensor layers. The sliders below start at zero and adjust that development; Reset returns them to zero."
    : p ? p.source : i === -2 ? "The camera's own picture, with no processing."
    : "The neutral development, as Sigma Photo Pro shows the file. Tune it with the sliders, or press ← Looks to compare looks and films.";
  $("#dName").textContent = p ? `${i+1}/${S.list.length} · ${p.name}` : $("#pName").textContent;
  $("#gridView").style.display = "none";
  $("#detail").classList.add("on");
  syncModeDeck();
  syncSliders();
  if (!noRender){ histTick(); renderBig(); }
}

// keepView: the app closed the editor itself (the photo cannot be shown, or
// the last photo was deleted), so the user's choice of start view stays.
function closeDetail(keepView){
  if (!keepView) store.set("view", "grid");
  if (ZOOM.on){ ZOOM.on = false; $("#stage").classList.remove("zoomed"); $("#zoomBtn")?.classList.remove("on"); $("#big").style.width = ""; }
  $("#detail").classList.remove("on");
  $("#gridView").style.display = "";
  syncModeDeck();
  drawGrid();
  const t = document.querySelector(`.tile[data-i="${S.idx}"]`); t?.scrollIntoView({block:"center"});
}

// ---------- undo ----------
// A history of the editor's states for the photo being edited: the preset,
// its sliders and its crop. A snapshot is taken once the state has been
// still for half a second, so a slider drag is one step, not a hundred.
// The history is per photo: changing photo starts it again.
const HIST = {undo: [], redo: [], cur: null, applying: false, timer: null};
function snapState(){
  if (!S.photo) return null;
  return {photo: S.photo.id, idx: S.idx, preset: current()?.id || "",
          params: {...S.params}, geo: {...(GEO[S.photo.id] || {})}};
}
function sameSnap(a, b){
  return !!a && !!b && a.photo === b.photo && a.preset === b.preset &&
    a.idx === b.idx &&
    JSON.stringify(a.params) === JSON.stringify(b.params) &&
    JSON.stringify(a.geo) === JSON.stringify(b.geo);
}
function histTick(){
  clearTimeout(HIST.timer); HIST.timer = null;
  if (HIST.applying) return;
  const s = snapState();
  if (!s) return;
  if (!HIST.cur || HIST.cur.photo !== s.photo){ HIST.undo = []; HIST.redo = []; HIST.cur = s; paintUndo(); return; }
  if (sameSnap(s, HIST.cur)) return;
  HIST.undo.push(HIST.cur);
  if (HIST.undo.length > 100) HIST.undo.shift();
  HIST.cur = s;
  HIST.redo = [];
  paintUndo();
}
function histSchedule(ms = 350){
  if (HIST.applying) return;
  clearTimeout(HIST.timer);
  HIST.timer = setTimeout(histTick, ms);
}
function paintUndo(){
  const u = $("#undoBtn"), r = $("#redoBtn");
  if (u) u.disabled = !HIST.undo.length;
  if (r) r.disabled = !HIST.redo.length;
  paintHistory();
}
function snapSummary(s, prev){
  if (!prev) return s.preset ? (S.list.find(p => p.id === s.preset)?.name || "Preset") : (s.idx === -2 ? "Original" : "Neutral");
  if (s.preset !== prev.preset) return "Preset: " + (S.list.find(p => p.id === s.preset)?.name || "Neutral");
  if (JSON.stringify(s.geo) !== JSON.stringify(prev.geo)) return "Crop / rotate";
  const diffs = [];
  for (const k of Object.keys(s.params || {})){
    if (s.params[k] !== prev.params?.[k]) diffs.push(k);
  }
  if (!diffs.length) return "State";
  return diffs.slice(0, 2).join(", ") + (diffs.length > 2 ? ` +${diffs.length - 2}` : "");
}
function paintHistory(){
  const list = $("#histList");
  if (!list) return;
  const all = [...HIST.undo, ...(HIST.cur ? [HIST.cur] : []), ...[...HIST.redo].reverse()];
  const curIdx = HIST.undo.length;
  if (!all.length){ list.innerHTML = '<div class="src">No history yet.</div>'; return; }
  list.innerHTML = all.map((s, i) => `<div class="histRow${i === curIdx ? " cur" : ""}" data-hi="${i}"><span class="hname">${i + 1}. ${esc(snapSummary(s, all[i - 1]))}</span></div>`).join("");
  list.querySelectorAll(".histRow").forEach(el => el.onclick = () => jumpHistory(+el.dataset.hi));
  list.scrollTop = list.scrollHeight;
}
async function jumpHistory(target){
  const all = [...HIST.undo, ...(HIST.cur ? [HIST.cur] : []), ...[...HIST.redo].reverse()];
  if (target < 0 || target >= all.length) return;
  HIST.undo = all.slice(0, target);
  HIST.redo = all.slice(target + 1).reverse();
  await applySnap(all[target]);
}
function setPresetLabels(i){
  const p = S.list[i] || null;
  S.base = {...NEUTRAL, ...(p ? p.params : {})};
  $("#pName").textContent = p ? p.name : (i === -2 ? "Original (camera JPEG)" : "Neutral");
  $("#pSrc").textContent = p && p.params?.maxDetail
    ? "Max Detail develops the raw sensor layers. The sliders below start at zero and adjust that development; Reset returns them to zero."
    : p ? (p.source || "") : i === -2 ? "The camera's own picture, with no processing."
    : "The neutral development, as Sigma Photo Pro shows the file. Tune it with the sliders, or press ← Looks to compare looks and films.";
  $("#dName").textContent = p ? `${i+1}/${S.list.length} · ${p.name}` : $("#pName").textContent;
}
// applySnap puts a remembered state back: preset labels, sliders and crop.
async function applySnap(s){
  HIST.applying = true;
  clearTimeout(HIST.timer); HIST.timer = null;
  try {
    if (JSON.stringify(GEO[s.photo] || {}) !== JSON.stringify(s.geo)) await saveGeometry({...s.geo});
    if (s.preset !== (current()?.id || "") || s.idx !== S.idx){
      if (s.preset){
        const i = S.list.findIndex(p => p.id === s.preset);
        if (i >= 0){ S.idx = i; setPresetLabels(i); }
      } else {
        S.idx = s.idx === -2 ? -2 : -1;
        setPresetLabels(S.idx);
      }
    }
    S.params = {...s.params};
    syncSliders(); renderBig();
  } finally {
    HIST.cur = s; HIST.applying = false; paintUndo();
  }
}
async function undoStep(){
  histTick();
  if (!HIST.undo.length){ toast("Nothing to undo", 2500); return; }
  HIST.redo.push(HIST.cur);
  await applySnap(HIST.undo.pop());
}
async function redoStep(){
  if (!HIST.redo.length){ toast("Nothing to redo", 2500); return; }
  HIST.undo.push(HIST.cur);
  await applySnap(HIST.redo.pop());
}

function stepPreset(d){
  if (!S.list.length) return;
  const n = S.idx < 0 ? (d > 0 ? 0 : S.list.length-1) : (S.idx + d + S.list.length) % S.list.length;
  openDetail(n);
}

function bigW(){ const st = $("#stage"); return Math.min(2800, Math.round(st.clientWidth * (window.devicePixelRatio||1) / 40) * 40); }

let renderSeq = 0, renderTimer = 0;
// While a slider is dragged (changes closer than 400 ms apart) the view
// shows quick renders: half size, no sharpening, at most one in flight;
// 350 ms after the last change comes the full render.
const DRAG = {last: 0, busy: false, pending: false, final: 0};
function scheduleRender(){
  if (gpuUsable()){ clearTimeout(renderTimer); renderTimer = setTimeout(gpuNow, 0); return; }
  const now = performance.now(), dragging = now - DRAG.last < 400 && !ZOOM.on && !$("#big").hidden;
  DRAG.last = now;
  clearTimeout(renderTimer); clearTimeout(DRAG.final);
  if (!dragging){ renderTimer = setTimeout(renderBig, 70); return; }
  if (DRAG.busy) DRAG.pending = true; else renderFast();
  DRAG.final = setTimeout(renderBig, 350);
}
function renderFast(){
  if (!S.photo) return;
  DRAG.busy = true; DRAG.pending = false;
  const seq = renderSeq, img = new Image();
  img.onload = img.onerror = () => {
    DRAG.busy = false;
    if (img.naturalWidth && seq === renderSeq) $("#big").src = img.src;
    if (DRAG.pending) renderFast();
  };
  img.src = renderURL({w: Math.max(320, Math.round(bigW() / 2 / 40) * 40), params: S.params, big: true, fast: true});
}
// ---------- 100% view ----------
// ZOOM: the window's centre (cx, cy) as fractions of the full-resolution,
// geometry-applied frame; full = [W, H, x0, y0] from the last response.
const ZOOM = {on: false, cx: .5, cy: .5, full: null, drag: null, scale: 1, timer: null, ctl: null, space: false};
function zoomQuery(){
  const st = $("#stage"), d = window.devicePixelRatio || 1, s = ZOOM.scale || 1;
  return `&z=1&zx=${ZOOM.cx.toFixed(4)}&zy=${ZOOM.cy.toFixed(4)}&zw=${Math.round(st.clientWidth * d / s)}&zh=${Math.round(st.clientHeight * d / s)}`;
}
// zoomBadge shows the magnification in the corner of the view.
function zoomBadge(){
  const b = $("#zoomPct");
  if (!ZOOM.on){ b.textContent = ""; return; }
  b.textContent = Math.round(ZOOM.scale * 100) + "%";
}
function scheduleZoomRender(){
  clearTimeout(ZOOM.timer);
  ZOOM.timer = setTimeout(() => renderBig(), 45);
}
// zoomAt changes the magnification by factor, keeping the point under the
// cursor where it is. From the fit view it starts the 100% view there.
function zoomAt(e, factor){
  if (CROP.on) return;
  const st = $("#stage"), r = (ZOOM.on ? st : shown()).getBoundingClientRect();
  if (!r.width || !r.height) return;
  const u = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  const v = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  if (!ZOOM.on){
    if (factor <= 1) return; // fit view: nothing to zoom out of
    ZOOM.on = true; ZOOM.scale = 1;
    ZOOM.cx = u; ZOOM.cy = v;
    $("#stage").classList.add("zoomed");
    $("#zoomBtn")?.classList.add("on");
    zoomBadge(); scheduleZoomRender();
    return;
  }
  const s1 = Math.max(1, Math.min(8, ZOOM.scale * factor));
  if (s1 === 1 && factor < 1){ setZoom(false); return; }
  if (s1 === ZOOM.scale) return;
  // The window covers stage/scale of the frame; keep the cursor's point still.
  const d = window.devicePixelRatio || 1, f = ZOOM.full;
  const fw = f ? f[0] : st.clientWidth * d, fh = f ? f[1] : st.clientHeight * d;
  const px = ZOOM.cx + (u - 0.5) * (st.clientWidth * d / ZOOM.scale) / fw;
  const py = ZOOM.cy + (v - 0.5) * (st.clientHeight * d / ZOOM.scale) / fh;
  ZOOM.scale = s1;
  ZOOM.cx = Math.max(0, Math.min(1, px - (u - 0.5) * (st.clientWidth * d / s1) / fw));
  ZOOM.cy = Math.max(0, Math.min(1, py - (v - 0.5) * (st.clientHeight * d / s1) / fh));
  zoomBadge(); scheduleZoomRender();
}
async function renderZoom(url, seq){
  if (ZOOM.ctl) ZOOM.ctl.abort();
  ZOOM.ctl = new AbortController();
  const busy = setTimeout(() => $("#busy").style.display = "block", 150);
  try {
    const res = await fetch(url + zoomQuery(), {signal: ZOOM.ctl.signal});
    if (!res.ok) throw new Error(await res.text());
    const f = (res.headers.get("X-Full") || "").split(",").map(Number);
    const blob = await res.blob();
    if (seq !== renderSeq) return;
    if (f.length === 4) ZOOM.full = f;
    const big = $("#big"), old = big.src;
    big.onload = () => { big.style.width = $("#stage").clientWidth + "px"; big.style.transform = ""; zoomBadge(); afterBig(); };
    big.src = URL.createObjectURL(blob);
    if (old.startsWith("blob:")) URL.revokeObjectURL(old);
  } catch (e) { if (e.name !== "AbortError") toast("Render failed: " + esc(e.message)); }
  finally { clearTimeout(busy); $("#busy").style.display = "none"; }
}
// setZoom turns the 100% view on (centred at cx, cy) or off.
function setZoom(on, cx, cy){
  if (on && CROP.on) return;
  ZOOM.on = on;
  if (on){ ZOOM.cx = cx ?? ZOOM.cx; ZOOM.cy = cy ?? ZOOM.cy; ZOOM.scale = 1; }
  $("#stage").classList.toggle("zoomed", on);
  $("#zoomBtn")?.classList.toggle("on", on);
  if (!on){ $("#big").style.width = ""; $("#big").style.transform = ""; }
  zoomBadge();
  renderBig();
}
function zoomInit(){
  const big = $("#big");
  $("#zoomBtn").onclick = () => setZoom(!ZOOM.on, .5, .5);
  $("#zoomPct").onclick = () => {
    if (!ZOOM.on) return;
    const steps = [1, 2, 4, 8];
    const next = steps.find(s => s > ZOOM.scale + 0.05);
    if (!next){ setZoom(false); return; }
    ZOOM.scale = next; zoomBadge(); scheduleZoomRender();
  };
  // The wheel zooms the picture itself: 100% up to 800%, centred on the
  // cursor, and back out to the fit view.
  $("#stage").addEventListener("wheel", e => {
    if (!S.photo || CROP.on || e.target.closest("#cropBar")) return;
    e.preventDefault();
    zoomAt(e, Math.exp(-e.deltaY * 0.0015));
  }, {passive: false});
  $("#stage").addEventListener("dblclick", e => {
    if (!S.photo || CROP.on || e.target.closest("#cropBar")) return;
    if (ZOOM.on){ setZoom(false); return; }
    const r = shown().getBoundingClientRect();
    if (!r.width || !r.height) return;
    setZoom(true, Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)));
  });
  const startPan = e => {
    if (!ZOOM.on || e.button !== 0 || e.target.closest("#cropBar")) return;
    e.preventDefault();
    ZOOM.drag = {x: e.clientX, y: e.clientY};
    big.classList.add("drag");
  };
  big.addEventListener("mousedown", startPan);
  $("#stage").addEventListener("mousedown", e => { if (ZOOM.space && ZOOM.on) startPan(e); });
  window.addEventListener("keydown", e => {
    if (e.code === "Space" && ZOOM.on && !e.target.matches("input,textarea,select")){
      e.preventDefault(); ZOOM.space = true; $("#stage").classList.add("panning");
    }
  });
  window.addEventListener("keyup", e => {
    if (e.code === "Space"){ ZOOM.space = false; $("#stage").classList.remove("panning"); }
  });
  window.addEventListener("mousemove", e => {
    if (!ZOOM.drag) return;
    big.style.transform = `translate(${e.clientX - ZOOM.drag.x}px, ${e.clientY - ZOOM.drag.y}px)`;
  });
  window.addEventListener("mouseup", e => {
    if (!ZOOM.drag) return;
    const d = window.devicePixelRatio || 1, f = ZOOM.full;
    const dx = (e.clientX - ZOOM.drag.x) * d / (ZOOM.scale || 1), dy = (e.clientY - ZOOM.drag.y) * d / (ZOOM.scale || 1);
    ZOOM.drag = null;
    big.classList.remove("drag");
    if (f && (Math.abs(dx) > 1 || Math.abs(dy) > 1)){
      ZOOM.cx = Math.max(0, Math.min(1, ZOOM.cx - dx / f[0]));
      ZOOM.cy = Math.max(0, Math.min(1, ZOOM.cy - dy / f[1]));
      renderBig();
    } else big.style.transform = "";
  });
}

// ---------- GPU preview (gpu.js) ----------
// In plain viewing the photo is drawn on the GPU from the Base and a recipe
// of the settings; zoom, crop, the camera original and settings the recipe
// sends back to the CPU (colour blotches) use the server render.
const GPUV = {ok: null, busy: false, pending: false, ctl: null};
function gpuUsable(showOrig){
  if (showOrig || ZOOM.on || CROP.on || store.get("gpu", true) === false) return false;
  if (GPUV.ok === null){ try { GPUV.ok = GPU.init($("#bigGL"), () => { GPUV.ok = false; gpuOff(); if ($("#detail").classList.contains("on")) renderBig(); }, () => { GPUV.ok = null; if ($("#detail").classList.contains("on")) renderBig(); }); } catch (e) { console.warn("GPU preview off:", e); GPUV.ok = false; } }
  return GPUV.ok;
}
function gpuOff(){ $("#stage").classList.remove("gpu"); }
// renderGPU draws the settings of render URL url; false: use the server.
async function renderGPU(url, seq){
  const query = url.split("?")[1];
  // The Base depends on everything but the settings — except an IR look,
  // which develops other layers.
  const p = new URLSearchParams(query), f = JSON.parse(p.get("p") || "{}").filter || "";
  const key = ["id", "w", "comp", "m", "g", "src"].map(k => k + "=" + (p.get(k) || "")).join("&") + (f.startsWith("ir-") ? "&ir=" + f : "");
  try {
    if (GPUV.ctl) GPUV.ctl.abort();
    GPUV.ctl = new AbortController();
    const resp = await fetch("/api/gpu/recipe?" + query, {signal: GPUV.ctl.signal}), src = resp.headers.get("X-Base-Source") || "";
    if (!resp.ok) throw new Error("recipe " + resp.status);
    const r = await resp.json();
    // A new Base when the photo or size changes, or its source does (a colour
    // film renders from the raw layers; the raw decode replaces the JPEG).
    if (GPU.base?.key !== key || GPU.base.src !== src) await GPU.loadBase(query, key, src);
    if (seq !== renderSeq) return true;
    if (r.cpu) return false;
    await GPU.prepare(r);
    if (seq !== renderSeq) return true;
    GPU.draw(r);
    $("#stage").classList.add("gpu");
    syncOrigImg();
    // The histogram reads the image back from the GPU (~50 ms): not on
    // every frame of a drag, once it settles.
    clearTimeout(GPUV.hist); GPUV.hist = setTimeout(afterBig, 250);
    return true;
  } catch (e) { if (e.name === "AbortError") return true; console.warn("GPU render failed:", e); return false; }
}
// gpuNow draws the current settings, at most one at a time (the latest wins).
async function gpuNow(){
  if (GPUV.busy){ GPUV.pending = true; return; }
  GPUV.busy = true; GPUV.pending = false;
  try { await renderBig(); } finally { GPUV.busy = false; if (GPUV.pending) gpuNow(); }
}

function syncOrigImg(){
  if (!S.photo || !VIEW.split) return;
  const u = renderURL({w: bigW(), comp: "0", camera: true, big: true});
  if ($("#bigOrig").dataset.origUrl !== u){
    $("#bigOrig").dataset.origUrl = u;
    $("#bigOrig").src = u;
  }
}

async function renderBig(showOrig){
  if (!S.photo) return;
  if (!showOrig) histSchedule();
  const seq = ++renderSeq;
  const p = current();
  let url;
  if (showOrig || S.idx === -2 && !dirty()) url = renderURL({w: bigW(), comp: "0", camera: true, big: true});
  else if (p && !dirty()) url = renderURL({w: bigW(), preset: p.id, big: true});
  else url = renderURL({w: bigW(), params: S.params, big: true});
  VIEW.tag = showOrig ? "CAMERA ORIGINAL" : (dirty() ? "tuned" : (p ? "preset" : ""));
  setTag();
  if (ZOOM.on && !showOrig){ gpuOff(); renderZoom(url, seq); return; }
  if (gpuUsable(showOrig) && S.params){
    const gurl = renderURL({w: bigW(), params: S.params, big: true});
    if (await renderGPU(gurl, seq)) return;
  }
  gpuOff();
  const img = new Image();
  const busy = setTimeout(() => $("#busy").style.display = "block", 150);
  img.onload = () => { clearTimeout(busy); $("#busy").style.display = "none"; if (seq === renderSeq){ $("#big").src = img.src; $("#big").onload = afterBig; } };
  if (!showOrig) syncOrigImg();
  img.onerror = () => { clearTimeout(busy); $("#busy").style.display = "none"; toast("Render failed."); };
  img.src = url;
}

// ---------- straighten + crop ----------
// GEO[id]: the photo's saved geometry {angle, x, y, w, h} (crop in [0,1] of
// the rotated frame). The server applies it to every render and export.
const GEO = {};
function geoKey(id){
  const g = GEO[id];
  if (!g || (!(g.turn % 4) && !g.flipH && !g.flipV && Math.abs(g.angle || 0) < 1e-6 && Math.abs(g.perspV || 0) < 1e-6 && Math.abs(g.perspH || 0) < 1e-6 && (!g.w || (g.x === 0 && g.y === 0 && g.w === 1 && g.h === 1)))) return "";
  return [g.turn || 0, g.angle || 0, g.x || 0, g.y || 0, g.w || 0, g.h || 0, g.flipH ? 1 : 0, g.flipV ? 1 : 0, g.perspV || 0, g.perspH || 0].map(v => (+v).toFixed(4)).join(",");
}
async function loadGeo(id){
  try {
    const g = await (await fetch("/api/geometry?id=" + id)).json();
    const before = geoKey(id);
    GEO[id] = g;
    if (geoKey(id) !== before && S.photo?.id === id){ $("#detail").classList.contains("on") ? renderBig() : drawGrid(); }
  } catch {}
  $("#cropBtn")?.classList.toggle("on", !!geoKey(id));
  if (S.photo?.id === id) syncRot();
}

// Rotation of the current photo in degrees (counter-clockwise positive):
// quarter turns clockwise (the frame turns portrait/landscape) plus the
// straighten angle within ±45°.
function rotOf(id){
  const g = GEO[id] || {};
  let r = -90 * (g.turn || 0) + (+g.angle || 0);
  while (r > 180) r -= 360;
  while (r <= -180) r += 360;
  return r;
}
function syncRot(){
  if (!S.photo || !$("#rot")) return;
  const g = GEO[S.photo.id] || {};
  const r = rotOf(S.photo.id);
  $("#rot").value = r;
  $("#rotVal").textContent = (Math.round(r * 10) / 10) + "°";
  $("#flipH")?.classList.toggle("on", !!g.flipH);
  $("#flipV")?.classList.toggle("on", !!g.flipV);
  const pv = +(g.perspV || 0), ph = +(g.perspH || 0);
  if ($("#perspV")){ $("#perspV").value = pv; $("#perspVVal").textContent = (pv > 0 ? "+" : "") + Math.round(pv * 100); paintFader($("#perspV")); }
  if ($("#perspH")){ $("#perspH").value = ph; $("#perspHVal").textContent = (ph > 0 ? "+" : "") + Math.round(ph * 100); paintFader($("#perspH")); }
}
let rotTimer = null;
function saveGeoDebounced(id, g){
  GEO[id] = g;
  syncRot();
  clearTimeout(rotTimer);
  rotTimer = setTimeout(async () => {
    const res = await fetch("/api/geometry", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({id, ...g})});
    if (!res.ok){ toast("Saving geometry failed: " + esc(await res.text())); return; }
    GEO[id] = await res.json();
    $("#cropBtn")?.classList.toggle("on", !!geoKey(id));
    if (S.photo?.id === id){ $("#detail").classList.contains("on") ? renderBig() : drawGrid(); }
  }, 220);
}
function setGeoPatch(patch){
  if (!S.photo) return;
  const id = S.photo.id;
  const cur = GEO[id] || {turn: 0, angle: 0, x: 0, y: 0, w: 0, h: 0};
  saveGeoDebounced(id, {...cur, ...patch});
}
// setRot saves a new rotation (the crop resets: the frame changed).
function setRot(r){
  if (!S.photo) return;
  r = Math.max(-180, Math.min(180, r));
  const ccw = Math.round(r / 90), angle = +(r - 90 * ccw).toFixed(2);
  const turn = (((-ccw) % 4) + 4) % 4;
  const id = S.photo.id;
  const cur = GEO[id] || {};
  saveGeoDebounced(id, {turn, angle, x: 0, y: 0, w: 0, h: 0, flipH: !!cur.flipH, flipV: !!cur.flipV, perspV: cur.perspV || 0, perspH: cur.perspH || 0});
}

const CROP = {on: false, g: null, aspect: 0, drag: null};
// Largest centred rectangle (fraction s of the frame) with no empty corners
// after rotating a W×H image by a degrees — same formula as the server.
function inscribed(a, W, H){
  const t = Math.abs(a) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return Math.min(W / (W * c + H * s), H / (W * s + H * c));
}
function cropBounds(){
  const b = $("#big"), s = inscribed(CROP.g.angle, b.naturalWidth || 3, b.naturalHeight || 2);
  return {lo: (1 - s) / 2, hi: (1 + s) / 2, s};
}
// k converts a pixel aspect (w/h) into the normalised one.
function normAspect(r){ const b = $("#big"); return r * (b.naturalHeight || 2) / (b.naturalWidth || 3); }
function cropAspect(){
  const v = $("#cropAsp").value;
  if (v === "0") return 0;
  if (v === "orig") return 1; // normalised 1 = the frame's own aspect
  return normAspect(+v);
}
// The largest crop of the chosen aspect, centred in the valid area.
function cropFull(){
  const {lo, s} = cropBounds(), k = cropAspect();
  let w = s, h = s;
  if (k){ if (k >= 1) h = s / k; else w = s * k; }
  CROP.g.x = 0.5 - w / 2; CROP.g.y = 0.5 - h / 2; CROP.g.w = w; CROP.g.h = h;
}
function cropClamp(){
  const {lo, hi} = cropBounds(), g = CROP.g, k = cropAspect();
  g.w = Math.min(g.w, hi - lo); g.h = Math.min(g.h, hi - lo);
  if (k){ if (g.w / g.h > k) g.w = g.h * k; else g.h = g.w / k; }
  g.x = Math.max(lo, Math.min(g.x, hi - g.w)); g.y = Math.max(lo, Math.min(g.y, hi - g.h));
}
function cropLayout(){
  const b = $("#big"), box = $("#cropBox"), g = CROP.g;
  b.style.transform = `rotate(${-g.angle}deg)`;
  box.style.left = (b.offsetLeft + g.x * b.clientWidth) + "px";
  box.style.top = (b.offsetTop + g.y * b.clientHeight) + "px";
  box.style.width = (g.w * b.clientWidth) + "px";
  box.style.height = (g.h * b.clientHeight) + "px";
  $("#cropAng").value = g.angle; $("#cropAngN").value = (+g.angle).toFixed(1);
}
function cropOpen(){
  if (!S.photo || CROP.on) return;
  gpuOff();
  if (ZOOM.on){ ZOOM.on = false; $("#stage").classList.remove("zoomed"); $("#zoomBtn")?.classList.remove("on"); $("#big").style.width = ""; }
  const g0 = GEO[S.photo.id] || {};
  CROP.on = true;
  CROP.g = {angle: g0.angle || 0, x: g0.x || 0, y: g0.y || 0, w: g0.w || 0, h: g0.h || 0};
  $("#cropAsp").value = "0";
  $("#stage").classList.add("crop");
  // Show the whole frame (no crop) with the current look, then lay out.
  const p = current();
  const opts = {w: bigW(), nogeo: true};
  if (p && !dirty()) opts.preset = p.id; else opts.params = S.params;
  const img = new Image();
  img.onload = () => {
    $("#big").onload = () => { if (!CROP.g.w) cropFull(); cropClamp(); cropLayout(); };
    $("#big").src = img.src;
  };
  img.src = renderURL(opts);
}
function cropClose(){
  CROP.on = false;
  $("#stage").classList.remove("crop");
  $("#big").style.transform = "";
  renderBig();
}
async function cropSave(){
  const g = CROP.g, {lo, s} = cropBounds();
  const full = Math.abs(g.angle) < 0.05 && g.w >= 0.999 && g.h >= 0.999;
  const turn = GEO[S.photo.id]?.turn || 0;
  const body = full ? {id: S.photo.id, turn, angle: 0, x: 0, y: 0, w: 0, h: 0}
                    : {id: S.photo.id, turn, angle: +(+g.angle).toFixed(2), x: g.x, y: g.y, w: g.w, h: g.h};
  const res = await fetch("/api/geometry", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  if (!res.ok){ toast("Saving the crop failed: " + esc(await res.text())); return; }
  GEO[S.photo.id] = await res.json();
  $("#cropBtn").classList.toggle("on", !!geoKey(S.photo.id));
  cropClose();
}
function cropInit(){
  $("#cropBtn").onclick = () => CROP.on ? cropClose() : cropOpen();
  $("#cropCancel").onclick = cropClose;
  $("#cropDone").onclick = cropSave;
  $("#cropReset").onclick = () => { CROP.g.angle = 0; $("#cropAsp").value = "0"; cropFull(); cropLayout(); };
  const cropGrids = ["", "grid-golden", "grid-cross", "grid-none"];
  let cropGridIdx = 0;
  $("#cropGrid").onclick = () => {
    cropGridIdx = (cropGridIdx + 1) % cropGrids.length;
    $("#cropBox").className = cropGrids[cropGridIdx];
  };
  const setAng = v => {
    CROP.g.angle = Math.max(-45, Math.min(45, +v || 0));
    // Keep the crop inside the new valid area (shrinks around its centre).
    const cx = CROP.g.x + CROP.g.w / 2, cy = CROP.g.y + CROP.g.h / 2;
    cropClamp();
    CROP.g.x = Math.max(cropBounds().lo, Math.min(cx - CROP.g.w / 2, cropBounds().hi - CROP.g.w));
    CROP.g.y = Math.max(cropBounds().lo, Math.min(cy - CROP.g.h / 2, cropBounds().hi - CROP.g.h));
    cropLayout();
  };
  $("#cropAng").oninput = e => setAng(e.target.value);
  $("#cropAngN").onchange = e => setAng(e.target.value);
  $("#cropAsp").onchange = () => { cropFull(); cropLayout(); };
  $("#cropBox").addEventListener("mousedown", e => {
    e.preventDefault();
    const corner = e.target.tagName === "I" ? e.target.className : "";
    CROP.drag = {corner, mx: e.clientX, my: e.clientY, g: {...CROP.g}};
  });
  window.addEventListener("mousemove", e => {
    const d = CROP.drag;
    if (!d) return;
    const b = $("#big"), dx = (e.clientX - d.mx) / b.clientWidth, dy = (e.clientY - d.my) / b.clientHeight;
    const {lo, hi} = cropBounds(), g = CROP.g, o = d.g, k = cropAspect();
    if (!d.corner){
      g.x = Math.max(lo, Math.min(o.x + dx, hi - o.w));
      g.y = Math.max(lo, Math.min(o.y + dy, hi - o.h));
    } else if (d.corner.length === 1) {
      // Edge handle (n, s, e, w): move that edge, preserving aspect if locked.
      if (d.corner === "e" || d.corner === "w"){
        const right = d.corner === "e", ax = right ? o.x : o.x + o.w;
        const mx = Math.max(lo, Math.min(hi, (right ? o.x + o.w : o.x) + dx));
        let w = Math.max(0.03, Math.abs(mx - ax)), h = k ? w / k : o.h;
        const maxW = right ? hi - ax : ax - lo;
        const f = Math.min(1, maxW / w, k ? (hi - lo) / h : 1);
        w *= f; h *= f;
        g.w = w; g.h = h;
        g.x = right ? ax : ax - w;
        if (k) g.y = Math.max(lo, Math.min(o.y + (o.h - h) / 2, hi - h));
      } else {
        const bottom = d.corner === "s", ay = bottom ? o.y : o.y + o.h;
        const my = Math.max(lo, Math.min(hi, (bottom ? o.y + o.h : o.y) + dy));
        let h = Math.max(0.03, Math.abs(my - ay)), w = k ? h * k : o.w;
        const maxH = bottom ? hi - ay : ay - lo;
        const f = Math.min(1, maxH / h, k ? (hi - lo) / w : 1);
        w *= f; h *= f;
        g.w = w; g.h = h;
        g.y = bottom ? ay : ay - h;
        if (k) g.x = Math.max(lo, Math.min(o.x + (o.w - w) / 2, hi - w));
      }
    } else {
      // The opposite corner stays put; the dragged one follows the mouse.
      const right = d.corner.includes("e"), bottom = d.corner.includes("s");
      const ax = right ? o.x : o.x + o.w, ay = bottom ? o.y : o.y + o.h;
      let mx = (right ? o.x + o.w : o.x) + dx, my = (bottom ? o.y + o.h : o.y) + dy;
      mx = Math.max(lo, Math.min(hi, mx)); my = Math.max(lo, Math.min(hi, my));
      let w = Math.max(0.03, Math.abs(mx - ax)), h = Math.max(0.03, Math.abs(my - ay));
      if (k){ if (w / h > k) w = h * k; else h = w / k; }
      const maxW = right ? hi - ax : ax - lo, maxH = bottom ? hi - ay : ay - lo;
      const f = Math.min(1, maxW / w, maxH / h);
      w *= f; h *= f;
      g.w = w; g.h = h;
      g.x = right ? ax : ax - w;
      g.y = bottom ? ay : ay - h;
    }
    cropLayout();
  });
  window.addEventListener("mouseup", () => { CROP.drag = null; });
  window.addEventListener("resize", () => { if (CROP.on) cropLayout(); });
}

// ---------- saved edits & snapshots (FoveonLab_Edits.json) ----------
const EDITS = {};
let CLIPBOARD_LOOK = null;
const STAGE_BGS = ["bg-black", "bg-dark", "bg-mid", "bg-light"];

function applyBackdrop(cls){
  const cur = STAGE_BGS.includes(cls) ? cls : store.get("stageBg", "bg-black");
  const st = $("#stage");
  STAGE_BGS.forEach(c => st.classList.remove(c));
  st.classList.add(cur);
  store.set("stageBg", cur);
}
function cycleBackdrop(){
  const cur = store.get("stageBg", "bg-black");
  applyBackdrop(STAGE_BGS[(STAGE_BGS.indexOf(cur) + 1) % STAGE_BGS.length]);
}

async function loadEdits(){
  try {
    const r = await fetch("/api/edits");
    if (!r.ok) return;
    const d = await r.json();
    for (const k of Object.keys(EDITS)) delete EDITS[k];
    Object.assign(EDITS, d || {});
    paintEditedBadges();
    paintSnapshots();
  } catch {}
}
function paintEditedBadges(){
  document.querySelectorAll(".ph").forEach(el => {
    el.classList.toggle("edited", hasSavedEdit(el.dataset.id));
  });
}
function savedEdit(id){
  if (EDITS[id]?.hasEdit) return {preset: EDITS[id].preset || "", params: EDITS[id].params};
  try { const v = localStorage.getItem("fl.edit." + id); return v ? JSON.parse(v) : null; } catch { return null; }
}
async function savePhotoEdits(){
  if (!S.photo || !S.params) return;
  const preset = current()?.id || "";
  store.set("edit." + S.photo.id, {preset, params: {...S.params}});
  try {
    const r = await fetch("/api/edits", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({id: S.photo.id, action: "save", preset, params: S.params}),
    });
    if (r.ok) EDITS[S.photo.id] = await r.json();
  } catch {}
  paintEditedBadges();
  toast("Saved to FoveonLab_Edits.json for this photo.", 3500);
}
function hasSavedEdit(id){ return !!savedEdit(id); }

function paintSnapshots(){
  const list = $("#snapList");
  if (!list) return;
  const snaps = (S.photo && EDITS[S.photo.id]?.snapshots) || [];
  if (!snaps.length){ list.innerHTML = '<div class="src">No snapshots for this photo.</div>'; return; }
  list.innerHTML = snaps.map((sn, i) => `<div class="snapRow" data-si="${i}"><span class="sname" title="${esc(sn.savedAt || "")}">${esc(sn.name)}</span><button class="sdel" data-del="${esc(sn.name)}" title="Delete snapshot">×</button></div>`).join("");
  list.querySelectorAll(".snapRow").forEach(row => {
    row.onclick = e => {
      if (e.target.closest(".sdel")) return;
      const sn = snaps[+row.dataset.si];
      if (!sn) return;
      histTick();
      if (sn.preset){
        const i = S.list.findIndex(p => p.id === sn.preset);
        if (i >= 0){ S.idx = i; setPresetLabels(i); }
      }
      S.params = {...NEUTRAL, ...sn.params};
      syncSliders(); renderBig();
      toast(`Applied snapshot "${esc(sn.name)}"`, 2500);
    };
  });
  list.querySelectorAll(".sdel").forEach(btn => {
    btn.onclick = async e => {
      e.stopPropagation();
      const r = await fetch("/api/edits", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({id: S.photo.id, action: "snapshot_del", name: btn.dataset.del}),
      });
      if (r.ok){ EDITS[S.photo.id] = await r.json(); paintSnapshots(); }
    };
  });
}
async function addSnapshot(){
  if (!S.photo || !S.params) return;
  const inp = $("#snapName");
  const name = (inp.value || "").trim() || `Snapshot ${((EDITS[S.photo.id]?.snapshots || []).length + 1)}`;
  const r = await fetch("/api/edits", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({id: S.photo.id, action: "snapshot_add", name, preset: current()?.id || "", params: S.params}),
  });
  if (!r.ok){ toast("Could not save snapshot: " + esc(await r.text()), 4000); return; }
  EDITS[S.photo.id] = await r.json();
  inp.value = "";
  paintSnapshots();
  toast(`Saved snapshot "${esc(name)}"`, 2500);
}

function copyLook(){
  if (!S.params) return;
  CLIPBOARD_LOOK = {preset: current()?.id || "", params: {...S.params}};
  const pb = $("#pasteLook"); if (pb) pb.disabled = false;
  toast("Look settings copied.", 2200);
}
function pasteLook(){
  if (!CLIPBOARD_LOOK || !S.photo) return;
  histTick();
  if (CLIPBOARD_LOOK.preset){
    const i = S.list.findIndex(p => p.id === CLIPBOARD_LOOK.preset);
    if (i >= 0){ S.idx = i; setPresetLabels(i); }
  }
  S.params = {...NEUTRAL, ...CLIPBOARD_LOOK.params};
  syncSliders(); renderBig();
  toast("Look settings pasted.", 2200);
}

// ---------- WB Eyedropper ----------
let WB_PICK = false;
function toggleWBPick(force){
  WB_PICK = force !== undefined ? force : !WB_PICK;
  $("#stage").classList.toggle("wbpick", WB_PICK);
  $("#wbPick")?.classList.toggle("on", WB_PICK);
  if (WB_PICK) toast("Click a neutral grey area on the photo to set white balance.", 3500);
}
function pickWBAt(e){
  if (!WB_PICK || !SCOPE_BUF || !S.params) return false;
  const b = shown(), r = b.getBoundingClientRect();
  if (!r.width || !r.height || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return false;
  const x = Math.min(SCOPE_BUF.w - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * SCOPE_BUF.w)));
  const y = Math.min(SCOPE_BUF.h - 1, Math.max(0, Math.floor((e.clientY - r.top) / r.height * SCOPE_BUF.h)));
  // Average a 5x5 patch around the click for noise resistance.
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  for (let dy = -2; dy <= 2; dy++){
    const yy = Math.max(0, Math.min(SCOPE_BUF.h - 1, y + dy));
    for (let dx = -2; dx <= 2; dx++){
      const xx = Math.max(0, Math.min(SCOPE_BUF.w - 1, x + dx));
      const o = (yy * SCOPE_BUF.w + xx) * 4;
      sr += SCOPE_BUF.px[o]; sg += SCOPE_BUF.px[o+1]; sb += SCOPE_BUF.px[o+2]; cnt++;
    }
  }
  const srgbDec = v => { const u = Math.max(1e-4, v / 255); return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); };
  const lr = srgbDec(sr / cnt), lg = srgbDec(sg / cnt), lb = srgbDec(sb / cnt);
  // Inverse of wbGains: log2(r/b) = 1.1*temp, log2(sqrt(r*b)/g) = 0.6*tint.
  const dTemp = -Math.log2(lr / lb) / 1.1;
  const dTint = -Math.log2(Math.sqrt(lr * lb) / lg) / 0.6;
  S.params.wbTemp = Math.max(-1, Math.min(1, +((S.params.wbTemp || 0) + dTemp).toFixed(2)));
  S.params.wbTint = Math.max(-1, Math.min(1, +((S.params.wbTint || 0) + dTint).toFixed(2)));
  toggleWBPick(false);
  syncSliders(); renderBig();
  toast(`White balance set (Temp ${S.params.wbTemp > 0 ? "+" : ""}${S.params.wbTemp}, Tint ${S.params.wbTint > 0 ? "+" : ""}${S.params.wbTint}).`, 2600);
  return true;
}

