"use strict";
const $ = s => document.querySelector(s);
const store = {
  get(k, d){ try { const v = localStorage.getItem("fl."+k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem("fl."+k, JSON.stringify(v)); } catch {} },
};

const SLIDERS = [
  ["exposure","Exposure",-2,2,.01,"tone"],
  ["contrast","Contrast",-2,2,.01,"tone"],
  ["blackness","Shadow (Blackness)",-2,2,.01,"tone"],
  ["highlight","Highlight",-2,2,.01,"tone"],
  ["fillLight","X3 Fill Light",-2,2,.01,"tone"],
  ["saturation","Saturation",-2,2,.01,"colour"],
  ["wbTemp","Temperature (cool ↔ warm)",-1,1,.01,"colour"],
  ["wbTint","Tint (green ↔ magenta)",-1,1,.01,"colour"],
  ["sharpness","Sharpness",-2,2,.01,"detail"],
  ["sppDetail","Detail (Sigma's own sharpening)",-1,1,.01,"detail"],
  ["chromaSmooth","Colour blotches (smooth)",0,1,.01,"detail"],
  ["r","Color adjust R",.7,1.3,.005,"colour"],
  ["g","Color adjust G",.7,1.3,.005,"colour"],
  ["b","Color adjust B",.7,1.3,.005,"colour"],
  ["layerBottom","Bottom layer (red)",-6,2,.05,"layer"],
  ["layerMiddle","Middle layer (green)",-6,2,.05,"layer"],
  ["layerTop","Top layer (blue)",-6,2,.05,"layer"],
  ["grain","Film grain (RMS-equivalent on the print)",0,80,.5,"film"],
  ["halation","Halation (red-layer glow)",0,1,.01,"film"],
  ["bloom","Optical bloom (highlight glow)",0,1,.01,"film"],
  ["splitShadowHue","Shadow tint hue (°)",0,360,1,"grading"],
  ["splitShadowSat","Shadow tint strength",0,1,.01,"grading"],
  ["splitHighHue","Highlight tint hue (°)",0,360,1,"grading"],
  ["splitHighSat","Highlight tint strength",0,1,.01,"grading"],
  ["splitBalance","Split balance (shadow ↔ high)",-1,1,.01,"grading"],
  ["vignetteAmount","Colour vignette (dark ↔ bright)",-1,1,.01,"grading"],
  ["vignetteMid","Vignette midpoint",0.05,0.95,.01,"grading"],
];
// Film grain is a film's published (or estimated) RMS granularity, with a
// size distribution set by the film's speed; the slider scales that film's
// grain. A crop or 100% view shows the same physical grain, a reduced view
// keeps the clumps that survive the pixel.
const GRAIN_TIPS = "Film grain as the RMS-equivalent granularity of the final image (Selwyn's law sizes it on the film, so it depends on the film format below). Choosing a film turns its own grain on: a slide's published RMS, a black-and-white film's published or estimated RMS, or — for every colour negative — one estimate from its ISO and grain class, marked (estimated), with the published RMS or PGI kept beside it. For a colour negative that G is a rendered look on a screen, not the published negative number. The slider scales the chosen film's grain and 0 means no grain; with no film selected it sets a grain by hand.";
// Layer mix presets, in stops per sensor layer (bottom, middle, top).
const LAYER_MIX = { top: [-6,-6,0] };
// The colour filters on the lens (Film & Darkroom); the IR looks and layer
// mixes stay in the Layer group. Both set params.filter (one filter).
const COLOUR_FILTERS = new Set(["yellow","deepyellow","orange","red","deepred","yellowgreen","green","blue","warm","cool"]);
const NEUTRAL = {exposure:0,contrast:0,blackness:0,highlight:0,saturation:0,sharpness:0,sppDetail:0,chromaSmooth:0,fillLight:0,r:1,g:1,b:1,wbTemp:0,wbTint:0,bloom:0,splitShadowHue:220,splitShadowSat:0,splitHighHue:40,splitHighSat:0,splitBalance:0,vignetteAmount:0,vignetteMid:0.5,curveL:null,curveR:null,curveG:null,curveB:null,hsl:null,whiteBalance:0,colorTemp:0,colorMode:4,maxDetail:false,mono:false,monoMixSet:false,monoR:0,monoG:0,monoB:1,monoTone:"",monoShadeRadius:0.5,monoShadeAmount:0,monoGrainSize:0,monoGrainRough:0.5,layerBottom:0,layerMiddle:0,layerTop:0,filter:"",grain:0,grainSet:false,halation:0,filmWidth:0,film:"",developer:"",devTime:0,push:0,paper:"",grade:"",ccY:0,ccM:0,ccC:0,printExp:0,dirCouplers:0,nd:"",ndMetered:false,gnd:"",gndAngle:0,gndPos:0,gndSoft:0.5};

const S = {
  photos: [], presets: [], photo: null,
  groups: new Set(store.get("groups", [])),
  showCal: !!store.get("showCal", false), // the [CAL] calibration presets, hidden by default
  cam: store.get("cam","auto"), src: store.get("src",""), q: "",
  list: [], idx: -1, params: null, base: null,
  looks: store.get("looks", ""), lookKey: "", lookGroups: null, lookOpen: null,
  sel: new Set(), selAnchor: null, filmTab: false,
};

function toast(html, ms=4000){
  const box = $("#toast");
  const item = document.createElement("div");
  item.className = "toast-item";
  item.innerHTML = html;
  box.appendChild(item);
  while (box.children.length > 4) box.firstElementChild.remove();
  setTimeout(() => {
    item.classList.add("fade");
    setTimeout(() => item.remove(), 220);
  }, ms);
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
// revealInFolder asks the server to show an exported file in the OS's file
// browser. It is a POST because it has an effect outside the page.
function revealInFolder(path){
  return fetch("/api/reveal", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({path})});
}
const comp = () => $("#comp").checked ? "1" : "0";
const tileW = () => Math.min(1600, Math.round(+$("#tileSize").value * (window.devicePixelRatio||1) / 40) * 40);
function renderURL(opts){
  const u = new URLSearchParams({id: S.photo.id, w: opts.w, comp: opts.comp ?? comp(), m: ACC.mode[S.photo.id] || "jpg"});
  if (opts.nogeo) u.set("nogeo", "1");
  else if (geoKey(S.photo.id)) u.set("g", geoKey(S.photo.id)); // new URL when the crop changes
  if (opts.preset) u.set("preset", opts.preset);
  if (opts.params) u.set("p", JSON.stringify(opts.params));
  if (opts.camera) u.set("src", "camera");
  // The big view: uncompressed (encoding a JPEG took longer than rendering).
  if (opts.big) u.set("fmt", "bmp");
  if (opts.fast) u.set("fast", "1");
  if (opts.norm) u.set("norm", "1");
  return "/api/render?" + u;
}

// ---------- photos ----------
async function loadPhotos(){
  S.photos = (await (await fetch("/api/photos")).json()) || [];
  const ids = new Set(S.photos.map(p => p.id));
  S.sel = new Set([...S.sel].filter(id => ids.has(id)));
  renderPhotoList();
}

function sortedPhotos(){
  const mode = $("#photoSort")?.value || "folder";
  const arr = S.photos.slice();
  if (mode === "name") arr.sort((a, b) => a.name.localeCompare(b.name));
  else if (mode === "rating") arr.sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));
  return arr;
}

function renderPhotoList(){
  const box = $("#photoList"); box.innerHTML = "";
  const empty = !S.photos.length;
  document.body.classList.toggle("empty", empty);
  $("#welcome").style.display = empty ? "block" : "none";
  if (empty) $("#welcomeText").textContent = "Choose the folder where your Sigma photos live. Foveon Lab reads .X3F files from Sigma cameras; nothing is moved or changed.";
  $("#bar").style.display = empty ? "none" : "";
  $("#grid").style.display = empty ? "none" : "";
  $("#gridNote").style.display = empty ? "none" : "";
  if (empty){ box.innerHTML = '<div class="empty">No photos yet. Your photos will appear here after you choose a folder.</div>'; paintSelection(); return; }
  const mode = $("#photoSort")?.value || "folder";
  const list = sortedPhotos();
  // One collapsible group per folder (or one flat list when sorted by name/rating).
  const collapsed = new Set(store.get("collapsedFolders", []));
  const counts = {};
  for (const p of list){ const fk = mode === "folder" ? p.folder : "All photos"; counts[fk] = (counts[fk] || 0) + 1; }
  let folder = null, group = null;
  for (const p of list){
    const fk = mode === "folder" ? p.folder : "All photos";
    if (fk !== folder){
      folder = fk;
      const head = document.createElement("div");
      head.className = "folder";
      group = document.createElement("div");
      group.className = "fgroup" + (mode === "folder" && collapsed.has(folder) ? " collapsed" : "");
      group.dataset.folder = folder;
      const paint = () => { head.innerHTML = `${group.classList.contains("collapsed") ? "▸" : "▾"} ${esc(head.dataset.folder)}<span class="n">(${counts[head.dataset.folder]})</span>`; };
      head.dataset.folder = folder;
      head.title = "Click to collapse or expand this folder";
      head.onclick = ((g, paint) => () => { g.classList.toggle("collapsed"); if (mode === "folder") setFolderCollapsed(g.dataset.folder, g.classList.contains("collapsed")); paint(); })(group, paint);
      paint();
      box.appendChild(head);
      box.appendChild(group);
    }
    const el = document.createElement("div");
    el.className = "ph" + (p.reject ? " rej" : "") + (typeof hasSavedEdit === "function" && hasSavedEdit(p.id) ? " edited" : "");
    el.dataset.id = p.id;
    const sub = p.unsupported ? "cannot be shown" : [p.lowRes && "low-res preview", p.rawDecoded && "raw data", p.info.ISO && "ISO "+p.info.ISO, p.info.SH_DESC, p.info.AP_DESC && "f/"+p.info.AP_DESC].filter(Boolean).join(" · ");
    el.innerHTML = `<img loading="lazy" src="/api/thumb?id=${p.id}" onerror="this.style.visibility='hidden'"><div>${esc(p.name)}<small>${esc(sub)}</small></div><i class="edot" title="Saved edit in FoveonLab_Edits.json"></i><span class="rate" title="Rating (1–5, X = rejected)">${p.reject ? "✕" : (p.rating ? "★"+p.rating : "")}</span><span class="star" title="Favorite (F) — five stars">${p.favorite ? "★" : "☆"}</span><span class="trash" title="Move to the Recycle Bin (Delete)">🗑</span>`;
    if (p.unsupported) el.title = p.unsupported;
    if (p.favorite) el.classList.add("fav");
    if (S.photo && p.id === S.photo.id) el.classList.add("sel");
    el.querySelector(".star").onclick = ev => { ev.stopPropagation(); toggleFavorite(p.id); };
    el.querySelector(".trash").onclick = ev => { ev.stopPropagation(); deletePhoto(p.id); };
    if (p.unsupported) el.style.opacity = .55;
    el.onclick = ev => photoClicked(p.id, ev);
    group.appendChild(el);
  }
  applyFavFilter();
  paintSelection();
}

// chooseFirstFolder is the welcome screen's one button: pick the folder,
// show its photos, and open the first one so there is a picture on screen.
async function chooseFirstFolder(){
  const b = $("#welcomePick"), old = b.textContent;
  b.disabled = true; b.textContent = "Waiting for the folder dialog…";
  try {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog: " + esc(await r.text()), 8000); return; }
    const {path} = await r.json();
    if (!path) return;
    const res = await fetch("/api/folders", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({photos:[path]})});
    if (!res.ok){ toast("Could not use that folder: " + esc(await res.text()), 8000); return; }
    await Promise.all([loadPhotos(), loadPresets(false)]);
    if (!S.photos.length){
      $("#welcomeText").textContent = "There is no .X3F file in that folder. Choose the folder that holds the Sigma photos (or use Import from card).";
      toast("No .X3F file in that folder. Choose another one.", 7000);
      return;
    }
    S.sel = new Set([S.photos[0].id]); S.selAnchor = S.photos[0].id;
    selectPhoto(S.photos[0].id);
    let i = S.list.findIndex(p => /standard/i.test(p.name));
    openDetail(i >= 0 ? i : -1);
  } finally {
    b.disabled = false; b.textContent = old;
  }
}


// demoInit shows the demo link only when the maintainer put a demo X3F in the
// build (demo/demo.X3F, -demo, or FOVEON_DEMO). No demo file ships with the
// source, and the copy lives in the cache for this run only.
async function demoInit(){
  let d = null;
  try { d = await (await fetch("/api/demo")).json(); } catch {}
  if (!d?.available) return;
  $("#demoRow").style.display = "";
  $("#welcomeDemo").textContent = `Try it with a demo photo (${(d.bytes/1048576).toFixed(1)} MB, not added to your library)`;
  $("#welcomeDemo").onclick = async () => {
    const a = $("#welcomeDemo"), old = a.textContent;
    a.style.pointerEvents = "none"; a.textContent = "Opening the demo photo…";
    try {
      const r = await fetch("/api/demo", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({action:"open"})});
      if (!r.ok){ toast("Could not open the demo: " + esc(await r.text()), 9000); return; }
      const o = await r.json();
      await Promise.all([loadPhotos(), loadPresets(false)]);
      const p = S.photos.find(x => x.id === o.photo);
      refreshList();
      if (p){ S.sel = new Set([p.id]); S.selAnchor = p.id; selectPhoto(p.id); openDetail(-1); }
    } catch (e) { toast("Could not open the demo: " + esc(e.message), 9000); }
    finally { a.style.pointerEvents = ""; a.textContent = old; }
  };
}

// A plain click opens one photo; ctrl/cmd-click adds or removes one; a
// shift-click adds everything between the last click and this one. The
// visible, filtered list is what "Export…" and the cull use.
function photoClicked(id, ev){
  const visible = visiblePhotos();
  if (ev.shiftKey && S.selAnchor && visible.some(p => p.id === S.selAnchor)){
    const a = visible.findIndex(p => p.id === S.selAnchor), b = visible.findIndex(p => p.id === id);
    if (a >= 0 && b >= 0){
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) S.sel.add(visible[i].id);
    }
  } else if (ev.ctrlKey || ev.metaKey){
    S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
    S.selAnchor = id;
  } else {
    S.sel = new Set([id]);
    S.selAnchor = id;
  }
  selectPhoto(id);
  paintSelection();
}

function paintSelection(){
  const n = S.sel.size;
  $("#selCount").textContent = n === 1 ? "1 selected" : `${n} selected`;
  document.querySelectorAll("#photoList .ph").forEach(el => el.classList.toggle("pick", S.sel.has(el.dataset.id)));
  const photo = S.photos.find(p => p.id === S.photo?.id);
  if (!n && photo){ S.sel = new Set([photo.id]); S.selAnchor = photo.id; }
}

// ---------- the filtered set ----------
// One predicate for the photo list, the cull, Export and Finish. A rejected
// photo is hidden by default (and can be shown again with the status filter);
// a rating filter is a threshold, and "Unrated" is its own choice.
function passesCull(p){
  if ($("#favOnly").checked && !p.favorite) return false;
  const st = $("#statusFilter")?.value || "hide";
  if (st === "hide" && p.reject) return false;
  if (st === "only" && !p.reject) return false;
  const rf = $("#ratingFilter")?.value || "any";
  if (rf === "unrated") return !p.rating;
  if (/^[1-5]$/.test(rf) && (p.rating || 0) < +rf) return false;
  const q = ($("#photoSearch")?.value || "").trim().toLowerCase();
  if (q){
    const hay = `${p.name} ${p.folder} ${p.camera || ""} ${p.info?.CAMMODEL || ""}`.toLowerCase();
    if (!q.split(/\s+/).every(w => hay.includes(w))) return false;
  }
  return true;
}
function visiblePhotos(){ return S.photos.filter(passesCull); }

// applyFavFilter also applies the cull filters: every .ph is shown or hidden,
// and a folder with nothing visible is hidden with its photos.
function applyFavFilter(){
  const favOn = $("#favOnly").checked;
  document.body.classList.toggle("favonly", favOn);
  const visible = new Set(visiblePhotos().map(p => p.id));
  for (const el of document.querySelectorAll("#photoList .ph")) el.classList.toggle("chidden", !visible.has(el.dataset.id));
  for (const g of document.querySelectorAll("#photos .fgroup")){
    const empty = !g.querySelector(".ph:not(.chidden)");
    g.classList.toggle("chidden", empty);
    g.previousElementSibling?.classList.toggle("chidden", empty);
  }
  const shown = visible.size, rejected = S.photos.filter(p => p.reject).length;
  $("#cullStats").textContent = `${shown} of ${S.photos.length}` + (rejected ? ` · ${rejected} rejected` : "");
}
// applyCullFilters is the filter controls' entry point; it keeps the cull
// view in step with the list and lets go of a photo that is no longer shown.
function applyCullFilters(){
  applyFavFilter();
  S.sel = new Set([...S.sel].filter(id => visiblePhotos().some(p => p.id === id)));
  paintSelection();
  if (CULL.on) cullGo(true);
}

function selectAllPhotos(){
  S.sel = new Set(visiblePhotos().map(p => p.id));
  paintSelection();
}
function selectFavoritePhotos(){
  S.sel = new Set(visiblePhotos().filter(p => p.favorite).map(p => p.id));
  paintSelection();
}

// deletePhoto moves a photo to the Recycle Bin / Trash after a confirmation
// (recoverable from there), drops it from the list and moves on to the next.
async function deletePhoto(id){
  const i = S.photos.findIndex(x => x.id === id);
  if (i < 0) return;
  const p = S.photos[i];
  if (!confirm(`Move ${p.name} to the Recycle Bin?

You can restore it from there.`)) return;
  const r = await fetch("/api/delete", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({id})});
  if (!r.ok){ toast("Could not delete: " + esc(await r.text()), 8000); return; }
  S.photos.splice(i, 1);
  document.querySelector(`.ph[data-id="${id}"]`)?.remove();
  toast(`${esc(p.name)} moved to the Recycle Bin.`, 5000);
  if (S.photo?.id === id){
    const next = S.photos[i] || S.photos[i - 1];
    if (next) selectPhoto(next.id); else closeDetail(true);
  }
}

// cullSet records one decision in the sidecar and repaints the one row. The
// star is rating 5: starring sets five stars, unstarring clears it.
async function cullSet(id, body){
  const p = S.photos.find(x => x.id === id);
  if (!p) return null;
  let r;
  try {
    const res = await fetch("/api/cull", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({id, ...body})});
    if (!res.ok) throw new Error(await res.text());
    r = await res.json();
  } catch (e) { toast("Could not save the cull decision: " + esc(e.message), 8000); return null; }
  p.rating = r.rating; p.reject = r.reject; p.favorite = r.favorite;
  paintPhotoRow(p);
  applyFavFilter();
  if (S.photo?.id === id) $("#photoInfo").textContent = photoInfoText(p);
  return p;
}
function paintPhotoRow(p){
  const el = document.querySelector(`#photoList .ph[data-id="${p.id}"]`);
  if (!el) return;
  el.classList.toggle("rej", !!p.reject);
  el.classList.toggle("fav", !!p.favorite);
  el.querySelector(".rate").textContent = p.reject ? "✕" : (p.rating ? "★"+p.rating : "");
  el.querySelector(".star").textContent = p.favorite ? "★" : "☆";
}
async function ratePhoto(id, n){ return cullSet(id, {rating: n}); }
// toggleFavorite stars or unstars a photo: five stars or none.
async function toggleFavorite(id){
  const p = S.photos.find(x => x.id === id);
  if (!p) return;
  return cullSet(id, {rating: p.favorite ? 0 : 5});
}

function setFolderCollapsed(folder, on){
  const s = new Set(store.get("collapsedFolders", []));
  if (on) s.add(folder); else s.delete(folder);
  store.set("collapsedFolders", [...s]);
}

// expandFolderOf opens the collapsed folder group holding a photo element.
function expandFolderOf(el){
  const g = el?.closest(".fgroup");
  if (!g || !g.classList.contains("collapsed")) return;
  g.classList.remove("collapsed");
  setFolderCollapsed(g.dataset.folder, false);
  const head = g.previousElementSibling;
  if (head?.classList.contains("folder")) head.firstChild.textContent = "▾ " + head.dataset.folder;
}

// ---------- accurate (raw-based) previews ----------
const ACC = {on: false, available: false, mode: {}, state: {}, timer: null, prefetchTimer: null};
function accLabel(p){
  if (!ACC.on || !p.accurate) return "";
  const st = ACC.state[p.id];
  if (st === "ready") return "ACCURATE PREVIEW (from the raw data)";
  if (st === "fast") return "ACCURATE PREVIEW (quick version, the full one follows)";
  if (st === "failed") return "accurate preview failed, showing the camera JPEG";
  return "decoding raw data for the accurate preview… (the camera JPEG is shown meanwhile)";
}
async function accInit(){
  try { const a = await (await fetch("/api/accurate")).json(); ACC.on = a.on; ACC.available = a.available; } catch {}
  $("#accurate").checked = ACC.on;
  $("#accLab").style.display = ACC.available ? "" : "none";
  $("#accurate").onchange = async e => {
    await fetch("/api/accurate", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({on: e.target.checked})});
    ACC.on = e.target.checked; ACC.mode = {}; ACC.state = {};
    e.target.blur();
    selectPhoto(S.photo?.id);
  };
}
// accWatch polls the selected photo's raw decode and swaps the views in.
function accWatch(){
  clearTimeout(ACC.timer);
  clearTimeout(ACC.prefetchTimer);
  const p = S.photo;
  if (!p || !p.accurate || (!ACC.on && !p.rawDecoded)) return;
  // Decode the neighbours too, so stepping with the arrow keys is instant —
  // but only once this photo's own decode is done. Prefetching while it is
  // still developing stole the cores from the picture being looked at, and a
  // click could wait behind a neighbour nobody was looking at.
  const i = S.photos.indexOf(p);
  const near = [i + 1, i - 1].map(k => S.photos[k]).filter(x => x && x.accurate).map(x => x.id);
  const id = p.id;
  ACC.timer = setTimeout(async () => {
    let r; try { r = await (await fetch("/api/rawstate?id=" + id)).json(); } catch { return; }
    if (S.photo?.id !== id) return;
    const was = ACC.state[id];
    ACC.state[id] = r.state;
    const mode = r.mode || (r.accurate ? "raw" : "jpg");
    if (mode !== (ACC.mode[id] || "jpg") || was !== r.state){
      const changed = mode !== (ACC.mode[id] || "jpg");
      ACC.mode[id] = mode;
      $("#photoInfo").textContent = photoInfoText(p);
      if (changed && mode !== "jpg"){ $("#detail").classList.contains("on") ? renderBig() : drawGrid(); S.lookKey = ""; }
    }
    if (r.state === "ready" || r.state === "failed"){
      if (near.length) ACC.prefetchTimer = setTimeout(() => {
        if (S.photo?.id === id) fetch("/api/rawprefetch?ids=" + near.join(",")).catch(() => {});
      }, 250);
    } else {
      accWatch();
    }
  }, ACC.state[id] ? 2000 : 300);
}

function photoInfoText(p){
  const i = p.info;
  return [accLabel(p), p.lowRes && "LOW-RES PREVIEW (567 px, no full-size preview in SD9/SD10 files)", p.rawDecoded && ((ACC.mode[p.id] || "").startsWith("raw") ? "RAW-DECODED (from the raw data, no in-camera look)" : "DEVELOPING THE RAW DATA (the camera's small preview is shown meanwhile)"), p.kind === "dng" && "OTHER CAMERA RAW (DNG): developed from its own colour matrix, no Foveon layers", p.kind === "image" && "NOT A FOVEON FILE: the presets only change its look", i.REPAIRED, i.CAMMODEL, i.LENS && "lens " + i.LENS, i.ISO && "ISO "+i.ISO, i.SH_DESC, i.AP_DESC && "f/"+i.AP_DESC, i.FLENGTH && i.FLENGTH !== "0" && i.FLENGTH+"mm", i.CM_DESC && "mode "+i.CM_DESC, i.WB_DESC && "WB "+i.WB_DESC, i.SPPGAP, i.TIME].filter(Boolean).join(" · ");
}

// applySourceLimits says, plainly, what another camera's raw can and cannot
// do here, and keeps the Foveon-only look controls out of the way. The IR
// looks and layer mixes are matrices on the sensor's three silicon layers;
// a DNG has no such layers, so offering them would be a lie and applying
// them would be Foveon maths on someone else's data.
function applySourceLimits(p){
  const foveon = !!p && p.kind === "x3f";
  const layerGrp = document.querySelector('#panel .grp[data-g="layer"]');
  if (layerGrp) layerGrp.style.display = foveon ? "" : "none";
  const lensRow = $("#lensFilterRow");
  if (lensRow) lensRow.style.display = foveon ? "" : "none";
  const note = $("#sourceNote");
  if (note){
    if (p && p.kind === "dng"){
      note.style.display = "";
      note.innerHTML = `<b>Another camera's raw (DNG)</b> — the file is demosaiced (Malvar–He–Cutler) and colour-managed from its own ColourMatrix / ForwardMatrix and AsShotNeutral, then the film looks run on linear light. The camera profile's tone curve is not applied and very bright detail clips. There are no Foveon layers here, so infrared looks and layer mixes are hidden; colour films are fitted to a colourimetric sRGB response rather than to silicon, and fine detail is approximate.`;
    } else if (p && p.kind === "image"){
      note.style.display = "";
      note.innerHTML = `<b>Not a raw file</b> — a JPEG/TIFF/PNG is already developed, so the presets change its look only. Infrared looks and layer mixes need Foveon layers and are hidden.`;
    } else {
      note.style.display = "none";
      note.innerHTML = "";
    }
  }
  if (!foveon && S.params){
    const had = (S.params.filter || "") || S.params.layerBottom || S.params.layerMiddle || S.params.layerTop || S.params.whiteBalance || S.params.camMode;
    S.params.filter = "";
    S.params.layerBottom = S.params.layerMiddle = S.params.layerTop = 0;
    S.params.whiteBalance = 0;
    S.params.camMode = "";
    if (had && typeof syncSliders === "function") syncSliders();
  }
}

// prefetchNeighbours prepares the photos beside the one on screen once it
// has been still for a moment: stepping to the next one otherwise starts a
// cold 2 s JPEG decode and Base build. The server gives way to any render
// that arrives, and a newer selection cancels the wait.
const PF = {timer: null};
function prefetchNeighbours(){
  clearTimeout(PF.timer);
  const p = S.photo;
  if (!p) return;
  const i = S.photos.indexOf(p);
  const near = [i + 1, i - 1].map(k => S.photos[k]).filter(x => x && !x.unsupported).map(x => x.id);
  if (!near.length) return;
  PF.timer = setTimeout(() => {
    if (S.photo?.id !== p.id || CULL.on) return;
    fetch("/api/prefetch?ids=" + near.join(",")).catch(() => {});
  }, 700);
}

function selectPhoto(id){
  const p = S.photos.find(x => x.id === id) || S.photos[0];
  if (!p) return;
  if (CULL.on){ cullShow(p); return; }
  const first = !S.photo; // the photo restored at start-up: keep folders as left
  S.photo = p; store.set("photo", p.id);
  if (!S.sel.size){ S.sel.add(p.id); S.selAnchor = p.id; }
  paintSelection();
  sppButton(); exportButtons();
  document.querySelectorAll(".ph").forEach(e => e.classList.toggle("sel", e.dataset.id === p.id));
  const phEl = document.querySelector(`.ph[data-id="${p.id}"]`);
  if (!first) expandFolderOf(phEl);
  phEl?.scrollIntoView({block:"nearest"});
  $("#photoTitle").textContent = `${p.folder} / ${p.name}`;
  const i = p.info;
  $("#photoInfo").textContent = photoInfoText(p);
  applySourceLimits(p);
  accWatch();
  prefetchNeighbours();
  if (typeof VIEW !== "undefined"){ VIEW.origToggle = false; $("#orig")?.classList.remove("on"); }
  if (typeof paintSnapshots === "function") paintSnapshots();
  loadGeo(p.id);
  // In the editor keep the SAME preset (by id, not list position — the list
  // can change with the camera) and any slider tweaks.
  const keep = current()?.id;
  refreshList();
  if ($("#detail").classList.contains("on") && p.unsupported){ closeDetail(true); return; }
  if ($("#detail").classList.contains("on")){
    // The mixer's unset state is per photo, so the sliders must be repainted
    // when a different file's header is now the source of the default.
    syncSliders();
    const i = keep ? S.list.findIndex(x => x.id === keep) : -1;
    if (i >= 0){
      S.idx = i;
      $("#dName").textContent = `${i+1}/${S.list.length} · ${S.list[i].name}`;
      renderBig();
    } else if (S.idx < 0) renderBig();
    else openDetail(S.list.length ? 0 : -1); // preset not offered for this camera
  } else if (!p.unsupported && store.get("view", "edit") === "edit") {
    // The editor was closed by the app (the last photo could not be shown),
    // not by the user: return to it for a photo that can be.
    openDetail(-1);
  } else drawGrid();
}

function stepPhoto(d){
  const list = visiblePhotos();
  if (!list.length) return;
  const i = list.findIndex(x => x === S.photo);
  const n = list[i < 0 ? (d > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, i + d))];
  if (n) selectPhoto(n.id);
}

// ---------- cull ----------
// The cull is a light view over the filtered list: the camera's embedded JPEG,
// one key per decision, and the next photo prefetched so 200 files stay
// instant. It shares S.photo with the grid, so Export, Finish and the side
// panels all agree on which photo is on screen.
const CULL = {on: false, busy: 0};
function cullList(){ return visiblePhotos(); }
function cullOpen(){
  if (!S.photos.length){ toast("Choose a photo folder first.", 5000); return; }
  if (!S.params){ S.base = {...NEUTRAL}; S.params = {...NEUTRAL}; }
  CULL.on = true;
  clearTimeout(ACC.timer); ACC.timer = null; // no rawstate polling behind the cull
  // The server stops raw decodes for the cull: the picture is the camera's
  // embedded preview and must not compete with a 10–25 s development.
  fetch("/api/cullmode", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({on:true})}).catch(()=>{});
  $("#gridView").style.display = "none";
  $("#detail").classList.remove("on");
  $("#cullView").classList.add("on");
  $("#cullToggle").classList.add("on");
  if (typeof syncModeDeck === "function") syncModeDeck();
  cullGo();
}
function cullClose(skipSelect){
  CULL.on = false;
  fetch("/api/cullmode", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({on:false})}).catch(()=>{});
  $("#cullView").classList.remove("on");
  $("#gridView").style.display = "";
  $("#cullToggle").classList.remove("on");
  if (typeof syncModeDeck === "function") syncModeDeck();
  if (!skipSelect){ if (S.photo) selectPhoto(S.photo.id); else drawGrid(); }
}
function cullGo(keep){
  const list = cullList();
  if (!list.length){
    $("#cullImg").classList.remove("on");
    $("#cullBusy").style.display = "block";
    $("#cullBusy").textContent = "Nothing in the filtered list. Loosen the rating or rejected filter.";
    $("#cullPos").textContent = "0/0"; $("#cullCount").textContent = "0 of 0";
    $("#cullName").textContent = ""; $("#cullFolder").textContent = "";
    return;
  }
  $("#cullBusy").textContent = "loading the embedded JPEG…";
  let i = list.findIndex(x => x.id === S.photo?.id);
  if (i < 0 && keep) i = 0;
  if (i < 0) i = 0;
  cullShow(list[i]);
}
function cullShow(p){
  S.photo = p; store.set("photo", p.id);
  if (!S.sel.has(p.id)){ S.sel = new Set([p.id]); S.selAnchor = p.id; }
  paintSelection();
  document.querySelectorAll(".ph").forEach(e => e.classList.toggle("sel", e.dataset.id === p.id));
  $("#photoTitle").textContent = `${p.folder} / ${p.name}`;
  $("#photoInfo").textContent = cullInfoText(p);
  sppButton(); exportButtons(); loadGeo(p.id);
  const list = cullList(), i = Math.max(0, list.findIndex(x => x.id === p.id));
  $("#cullPos").textContent = `${i+1}/${list.length}`;
  $("#cullCount").textContent = `${i+1} of ${list.length}`;
  $("#cullName").textContent = p.name;
  $("#cullFolder").textContent = p.folder;
  $("#cullView").classList.toggle("rejected", !!p.reject);
  const img = $("#cullImg"), busy = $("#cullBusy"), mine = ++CULL.busy;
  const rot = p.rotation || 0;
  busy.textContent = "loading the embedded JPEG…"; busy.style.display = "block";
  img.classList.remove("on");
  img.dataset.rot = rot;
  $("#cullLow").style.display = "none";
  img.onload = () => {
    if (mine !== CULL.busy) return;
    img.classList.add("on"); busy.style.display = "none"; cullFit(img, rot);
    // SD9/SD10 carry only a 567 px preview: it is all the camera stored, and
    // at cull size it cannot show focus. Say so and offer the developed frame
    // instead of pretending the enlargement is sharp.
    const w = img.naturalWidth, h = img.naturalHeight;
    const small = w > 0 && h > 0 && Math.max(w, h) < 900;
    $("#cullLow").style.display = small ? "block" : "none";
    if (small) $("#cullLowText").textContent = `The camera stored only a ${w}×${h} preview — too small to judge focus.`;
  };
  img.onerror = () => { if (mine !== CULL.busy) return; busy.textContent = p.unsupported || "This photo has no embedded preview Foveon Lab can show."; };
  img.src = "/api/cullimg?id=" + encodeURIComponent(p.id);
  paintCullRating(p);
  // The next two photos are warmed in the browser's cache and the server's
  // small LRU, so an arrow key shows the picture instead of waiting.
  for (let k = 1; k <= 2; k++){
    const q = list[i + k];
    if (q){ const pre = new Image(); pre.src = "/api/cullimg?id=" + encodeURIComponent(q.id); }
  }
}
// cullInfoText is the header line of the cull: camera facts only. It never
// mentions the accurate/raw preview or "raw-decoded", because the cull is
// showing the camera's embedded preview and no raw decode is running.
function cullInfoText(p){
  const i = p.info;
  return [i.REPAIRED, i.CAMMODEL, i.LENS && "lens " + i.LENS, i.ISO && "ISO "+i.ISO, i.SH_DESC, i.AP_DESC && "f/"+i.AP_DESC, i.FLENGTH && i.FLENGTH !== "0" && i.FLENGTH+"mm", i.CM_DESC && "mode "+i.CM_DESC, i.WB_DESC && "WB "+i.WB_DESC, i.SPPGAP, i.TIME].filter(Boolean).join(" · ");
}
function cullDevelop(){
  if (!S.photo) return;
  const p = S.photo;
  cullClose(true);
  openDetail(-1);
  toast(`Developing ${esc(p.name)} from its raw data. Press Z for 1:1 when it appears.`, 9000);
}
function paintCullRating(p){
  document.querySelectorAll("#cullRating button").forEach(b => b.classList.toggle("on", +b.dataset.n <= (p.rating || 0)));
  $("#cullReject").classList.toggle("on", !!p.reject);
  $("#cullClear").disabled = !p.rating && !p.reject;
}
// cullFit sizes the embedded JPEG for its rotation before turning it. The
// server never decodes a rotated preview (that cost seconds per frame); the
// browser turns the camera's own JPEG, and the pre-rotation box is chosen so
// the turned picture fits the stage.
function cullFit(img, rot){
  const st = $("#cullStage");
  if (!img.naturalWidth || !st.clientWidth) return;
  const swap = rot === 90 || rot === 270;
  const bw = swap ? st.clientHeight : st.clientWidth, bh = swap ? st.clientWidth : st.clientHeight;
  const s = Math.min(img.naturalWidth < 900 ? 2.5 : 1, bw / img.naturalWidth, bh / img.naturalHeight);
  img.style.width = (img.naturalWidth * s) + "px";
  img.style.height = (img.naturalHeight * s) + "px";
  img.style.transform = rot === 180 ? "rotate(180deg)" : rot === 90 ? "rotate(90deg)" : rot === 270 ? "rotate(-90deg)" : "";
}
function cullStep(d){
  const list = cullList();
  if (!list.length) return;
  const i = list.findIndex(x => x.id === S.photo?.id);
  const j = Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + d));
  if (j === i) return;
  cullShow(list[j]);
}
// cullAdvance chooses where to land after a decision: the next photo if this
// one is still in the filtered list, else whatever took its place.
function cullAdvanceFrom(id, was){
  paintCullRating(S.photo);
  if (!$("#cullAdvance").checked) return;
  const list = cullList();
  if (!list.length){ cullGo(); return; }
  let j = list.findIndex(x => x.id === id);
  if (j < 0) j = Math.min(was, list.length - 1);
  else j = Math.min(j + 1, list.length - 1);
  cullShow(list[j]);
}
async function cullRate(n){
  if (!S.photo) return;
  const id = S.photo.id, was = Math.max(0, cullList().findIndex(x => x.id === id));
  const p = await ratePhoto(id, n);
  if (!p) return;
  cullAdvanceFrom(id, was);
}
async function cullReject(){
  if (!S.photo) return;
  const id = S.photo.id, was = Math.max(0, cullList().findIndex(x => x.id === id));
  const p = await cullSet(id, {reject: true});
  if (!p) return;
  cullAdvanceFrom(id, was);
}
async function cullClear(){
  if (!S.photo) return;
  const p = await cullSet(S.photo.id, {clear: true});
  if (p) paintCullRating(p);
}


// ---------- presets ----------
async function loadPresets(reload){
  const data = await (await fetch("/api/presets" + (reload ? "?reload=1" : ""))).json();
  S.presets = data.presets || [];
  if (data.errors?.length) toast("XML errors: " + esc(data.errors.join("; ")), 8000);
  const sel = $("#srcSel"); const cur = S.src;
  sel.innerHTML = '<option value="">All files</option>' + [...new Set(S.presets.map(p => p.source))].sort().map(s => `<option>${esc(s)}</option>`).join("");
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : "";
  S.src = sel.value;
  drawChips();
}

function camFilter(){
  if (S.cam === "all") return null;
  if (S.cam === "auto") return S.photo?.camera || null;
  return S.cam;
}

function baseFiltered(){
  const cam = camFilter();
  // "velvia|portra" matches either term.
  const terms = S.q.toLowerCase().split("|").map(t => t.trim()).filter(Boolean);
  // Another camera's raw or an ordinary image has no Foveon layers or CAMF:
  // the IR looks, the Foveon white-balance codes and the per-camera colour
  // modes cannot mean anything there.
  const noLayers = !!S.photo && S.photo.kind !== "x3f";
  return S.presets.filter(p =>
    (S.showCal || p.group !== "CAL") &&
    (!noLayers || (p.group !== "IR" && p.group !== "WB" && p.group !== "CAMERA" && !p.camera)) &&
    (!cam || !p.camera || p.camera === cam) &&
    (!S.src || p.source === S.src) &&
    (!terms.length || terms.some(t => p.name.toLowerCase().includes(t))));
}

function drawChips(){
  const counts = {};
  for (const p of baseFiltered()) counts[p.group] = (counts[p.group]||0) + 1;
  const groups = Object.keys(counts).sort();
  // The calibration presets ([CAL] …: one slider step each, made to measure
  // Sigma Photo Pro) are not looks. They stay out of the list unless asked
  // for; the last chip says how many there are and brings them back.
  const cal = S.presets.filter(p => p.group === "CAL").length;
  const calChip = cal ? `<span class="chip cal ${S.showCal?"on":""}" id="calChip" title="Calibration presets: single slider steps used to measure Sigma Photo Pro, not looks. Click to ${S.showCal?"hide":"show"} them.">${S.showCal ? "hide" : "show"} calibration (${cal})</span>` : "";
  $("#chips").innerHTML = groups.map(g => `<span class="chip ${S.groups.has(g)?"on":""}" data-g="${esc(g)}">${esc(g)} ${counts[g]}</span>`).join("") + calChip;
  document.querySelectorAll(".chip[data-g]").forEach(c => c.onclick = () => {
    const g = c.dataset.g; S.groups.has(g) ? S.groups.delete(g) : S.groups.add(g);
    store.set("groups", [...S.groups]); refreshList(); drawGrid(); drawChips();
  });
  if ($("#calChip")) $("#calChip").onclick = () => {
    S.showCal = !S.showCal; store.set("showCal", S.showCal);
    if (!S.showCal && S.groups.delete("CAL")) store.set("groups", [...S.groups]);
    refreshList(); drawGrid(); drawChips();
  };
}

function refreshList(){
  const all = baseFiltered().filter(p => !S.groups.size || S.groups.has(p.group));
  S.list = all;
  S.lookMore = {};
  if (S.looks && S.lookGroups && S.lookKey === lookKey(all)){
    const byId = new Map(all.map(p => [p.id, p]));
    const open = S.lookOpen && S.lookGroups.find(g => g[0] === S.lookOpen);
    if (open) S.list = open.map(id => byId.get(id)).filter(Boolean);
    else {
      S.list = S.lookGroups.map(g => byId.get(g[0])).filter(Boolean);
      for (const g of S.lookGroups) S.lookMore[g[0]] = g.length - 1;
    }
    $("#count").textContent = open ? `${S.list.length} similar presets` : `${S.list.length} looks from ${all.length} presets`;
  } else $("#count").textContent = `${all.length} presets`;
}

// ---------- distinct looks ----------
function lookKey(list){
  return [S.photo?.id, comp(), S.looks, list.map(p => p.id).join(",")].join("|");
}

async function ensureLooks(){
  if (!S.looks || !S.photo || S.photo.unsupported) return;
  const all = baseFiltered().filter(p => !S.groups.size || S.groups.has(p.group));
  const key = lookKey(all);
  if (key === S.lookKey || key === S.lookPending) return;
  S.lookPending = key;
  $("#count").textContent = "grouping looks…";
  try {
    const res = await fetch("/api/looks", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.photo.id, comp: comp() === "1", presets: all.map(p => p.id), detail: S.looks})});
    if (!res.ok) throw new Error(await res.text());
    const {groups} = await res.json();
    if (S.lookPending !== key) return; // superseded
    S.lookGroups = groups; S.lookKey = key;
    if (S.lookOpen && !groups.some(g => g[0] === S.lookOpen)) S.lookOpen = null;
    refreshList(); drawGrid();
  } catch (e) { toast("Could not group looks: " + esc(e.message)); }
  finally { if (S.lookPending === key) S.lookPending = ""; }
}

// ---------- grid ----------
function drawGrid(){
  const g = $("#grid");
  g.classList.toggle("filmgrid", S.filmTab);
  document.body.classList.toggle("film", S.filmTab);
  $("#tabLooks").classList.toggle("on", !S.filmTab);
  $("#tabFilm").classList.toggle("on", S.filmTab);
  if (S.filmTab){ drawFilmGrid(g); return; }
  if (!S.photo){ g.innerHTML = '<div class="empty">Pick a photo on the left.</div>'; return; }
  if (S.photo.unsupported){ g.innerHTML = `<div class="empty">${esc(S.photo.unsupported)}</div>`; return; }
  g.style.gridTemplateColumns = `repeat(auto-fill,minmax(${$("#tileSize").value}px,1fr))`;
  const w = tileW();
  const origCap = S.photo.kind === "dng" ? "Original (DNG development)" : S.photo.kind === "image" ? "Original" : "Original (camera JPEG)";
  const origSub = S.photo.kind === "dng" ? "the file developed, no preset" : "no processing at all";
  const tiles = [
    `<div class="tile ref" data-i="-2"><div class="img"><img src="${renderURL({w, comp:"0", camera: true})}"></div><div class="cap">${origCap}<small>${origSub}</small></div></div>`,
    `<div class="tile ref" data-i="-1"><div class="img"><img src="${renderURL({w})}"></div><div class="cap">Neutral${(ACC.mode[S.photo.id] || "").startsWith("raw") ? " (accurate: from raw data)" : comp()==="1"?" (compensated)":""}<small>starting point for presets</small></div></div>`,
  ];
  if (S.looks && S.lookOpen && S.lookKey) tiles.unshift(`<div class="lookbar">Presets that look like <b>${esc(S.list[0]?.name || "")}</b> on this photo · <a id="lookBack">← all looks</a></div>`);
  S.list.forEach((p, i) => {
    const more = S.lookMore?.[p.id];
    const mode = p.params?.maxDetail ? `<b class="modeTag" title="A raw-development mode, not a slider bundle. The sliders start at zero and adjust the development.">RAW MODE</b> ` : "";
    const sub = p.params?.maxDetail ? `raw development · sliders start at 0${p.dupes?` · +${p.dupes} copies`:""}` : `${esc(p.source)}${p.dupes?` · +${p.dupes} copies`:""}${more ? ` · <a class="more" data-id="${esc(p.id)}">+${more} similar</a>` : ""}`;
    tiles.push(`<div class="tile${p.params?.maxDetail ? " mode" : ""}" data-i="${i}"><div class="img"><img loading="lazy" src="${renderURL({w, preset:p.id})}"></div><div class="cap">${mode}${esc(p.name)}<small>${sub}</small></div></div>`);
  });
  g.innerHTML = tiles.join("");
  g.querySelectorAll(".tile").forEach(t => t.onclick = () => openDetail(+t.dataset.i));
  g.querySelectorAll("a.more").forEach(a => a.onclick = e => { e.stopPropagation(); S.lookOpen = a.dataset.id; refreshList(); drawGrid(); g.scrollTop = 0; });
  if ($("#lookBack")) $("#lookBack").onclick = () => { S.lookOpen = null; refreshList(); drawGrid(); };
  ensureLooks();
}

// drawFilmGrid makes the film library a first-class place in the main
// window: every film the app can render, on this photo, grouped by kind.
// The controls in Film & Darkroom keep their behaviour and refine the film
// once it is chosen.
function filmUsable(f){
  return f.color && (f.kind === "slide" || f.kind === "cn") ||
    f.bw && (f.curve || (f.mono && Object.keys(f.mono).length));
}
function drawFilmGrid(g){
  if (!S.photo){ g.innerHTML = '<div class="empty">Pick a photo on the left.</div>'; return; }
  g.style.gridTemplateColumns = `repeat(auto-fill,minmax(${$("#tileSize").value}px,1fr))`;
  const w = tileW();
  const sections = [
    ["Colour slides", f => f.color && f.kind === "slide"],
    ["Colour negatives", f => f.color && f.kind === "cn"],
    ["Black and white", f => f.bw && filmUsable(f)],
  ];
  let items = [], html = "";
  html += `<div class="head">Films on this photo <span class="dim" style="font-weight:400">(brightness matched, highlights protected; click one to use it)</span></div>`;
  items.push(null);
  const cur = S.params?.film || "";
  html += `<div class="tile ref${cur ? "" : " cur"}" data-i="0"><div class="img"><img loading="lazy" src="${renderURL({w, params: {...NEUTRAL, film: "", grain: 0}})}"></div><div class="cap">No film<small>the photo without a film</small></div></div>`;
  for (const [title, keep] of sections){
    const list = FILMS.filter(f => keep(f) && filmUsable(f));
    if (!list.length) continue;
    html += `<div class="head">${esc(title)}</div>`;
    for (const f of list){
      const key = f.maker + " " + f.name;
      const p = {...NEUTRAL, film: key, mono: !!f.bw, grainSet: true};
      if (f.grain) p.grain = Math.round(f.grain * 2) / 2;
      items.push(f);
      const i = items.length - 1;
      html += `<div class="tile${key === cur ? " cur" : ""}" data-i="${i}"><div class="img"><img loading="lazy" src="${renderURL({w, params: p, norm: true})}"></div>` +
        `<div class="cap">${esc(f.name)}<small>${esc(f.maker)}${f.iso ? " · ISO " + f.iso : ""}${f.kind === "cn" ? " · G " + (Math.round(f.grain * 10) / 10) + " est." : f.rms ? " · RMS " + f.rms : f.pgi ? " · PGI " + f.pgi : f.grain_estimated ? " · grain estimated" : ""}</small></div></div>`;
    }
  }
  g.innerHTML = html;
  g.querySelectorAll(".tile").forEach(el => el.onclick = () => {
    const f = items[+el.dataset.i];
    openDetail(-1);
    if (f){ useFilm(f); openFilmGroup(); }
  });
}

// openFilmGroup shows the Film & Darkroom controls after a film is picked.
function openFilmGroup(){
  const grp = document.querySelector('#panel .grp[data-g="film"]');
  if (!grp || !grp.classList.contains("closed")) return;
  grp.classList.remove("closed");
  GROUPS_CLOSED.delete("film");
  store.set("groupsClosed", [...GROUPS_CLOSED]);
}

