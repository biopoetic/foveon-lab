"use strict";
// ---------- batch export ----------
const BATCH = {ctl: null, ids: [], running: false, done: false, run: 0, finish: false};

// batchLookName is the plain name of the look the batch will use.
function batchLookName(look){
  if (look === "__current"){
    const p = current();
    return dirty() ? (p ? p.name + " Edited" : "Edited") : (p ? p.name : "Neutral");
  }
  if (!look) return "Neutral";
  return S.presets.find(x => x.id === look)?.name || "Edited";
}
function batchButtonText(){
  const photosOn = CARD.settings?.platform === "darwin";
  return photosOn && $("#bPhotos").checked ? "Export to Photos" : "Export";
}
// batchArm brings the Export button back after a finished batch, when the
// user changes a setting: a finished "Done" is never a second run by accident.
function batchArm(){
  if (BATCH.running || !BATCH.done) return;
  BATCH.done = false;
  $("#bStart").disabled = false;
  $("#bStart").textContent = batchButtonText();
}

function batchIds(scope){
  const ok = x => !x.unsupported;
  if (scope === "all") return S.photos.filter(ok).map(x => x.id);
  if (scope === "filtered") return visiblePhotos().filter(ok).map(x => x.id);
  if (scope === "folder") return visiblePhotos().filter(x => ok(x) && x.folder === S.photo.folder).map(x => x.id);
  return visiblePhotos().filter(ok).map(x => x.id).filter(id => S.sel.has(id));
}

function batchOpen(scope, finish){
  if (!S.photo){ toast("Pick a photo first.", 4000); return; }
  BATCH.finish = !!finish;
  scope = scope || (CULL.on ? "filtered" : (S.sel.size > 1 ? "selected" : "folder"));
  BATCH.ids = [];
  const vis = visiblePhotos();
  const folder = vis.filter(x => x.folder === S.photo.folder && !x.unsupported);
  const all = S.photos.filter(x => !x.unsupported);
  const p = current();
  const tuned = !!S.params && (CULL.on || $("#detail").classList.contains("on")) && dirty();
  $("#batchTitle").textContent = finish ? "Export the filtered photos" : "Export photos";
  $("#bSelectedLab").textContent = `The selected photos (${batchIds("selected").length})`;
  $("#bFilteredLab").textContent = `The filtered photos (${batchIds("filtered").length})`;
  $("#bFolderLab").textContent = `This folder: ${S.photo.folder} (${folder.length} filtered photos)`;
  $("#bAllLab").textContent = `All listed photos (${all.length})`;
  const r = document.querySelector(`input[name=bScope][value="${scope}"]`);
  if (r) r.checked = true;
  $("#bPreset").textContent = tuned ? "Look: the current settings" : "Look: " + (p ? p.name : "Neutral");
  // Every preset the app has, including your own, plus the current tuning.
  const opts = [`<option value="">Neutral</option>`];
  if (tuned) opts.push(`<option value="__current">Current settings (tuned)</option>`);
  const byName = [...S.presets].sort((a, b) => (a.source + a.name).localeCompare(b.source + b.name));
  opts.push(byName.map(x => `<option value="${esc(x.id)}">${esc(x.name)} · ${esc(x.source)}</option>`).join(""));
  $("#bPresetSel").innerHTML = opts.join("");
  $("#bPresetSel").value = tuned && !p ? "__current" : (p ? p.id : "");
  const ids = batchIds(scope);
  const edits = ids.filter(hasSavedEdit);
  $("#bEditChoice").style.display = edits.length ? "" : "none";
  $("#bEditChoice").firstElementChild.textContent = `${edits.length} selected photo${edits.length > 1 ? "s have" : " has"} saved edits.`;
  document.querySelector('input[name=bEdits][value="preset"]').checked = true;
  const dest = store.get("exportFolder", "");
  $("#bDest").value = dest ? "chosen" : "";
  $("#bDestPath").value = dest;
  $("#bDestRow").style.display = dest ? "flex" : "none";
  const photosOn = CARD.settings?.platform === "darwin";
  $("#bPhotosRow").style.display = photosOn ? "" : "none";
  $("#bPhotos").checked = photosOn && !!CARD.settings?.photosApp;
  $("#bProg div").style.width = "0"; $("#bMsg").textContent = "";
  BATCH.running = false; BATCH.done = false;
  $("#bStart").disabled = false; $("#bStop").style.display = "none";
  $("#bStart").textContent = batchButtonText();
  $("#batch").classList.add("on");
}

async function batchStart(){
  if (BATCH.running || BATCH.done) return;
  const run = ++BATCH.run;
  const scope = document.querySelector('input[name=bScope]:checked').value;
  const ids = batchIds(scope);
  if (!ids.length){ $("#bMsg").textContent = "No photos to export. Select some first."; return; }
  const look = $("#bPresetSel").value;
  const keep = $("#bEditChoice").style.display !== "none" &&
    document.querySelector('input[name=bEdits]:checked').value === "keep";
  const paramsById = {};
  if (keep) for (const id of ids){ const e = savedEdit(id); if (e?.params) paramsById[id] = e.params; }
  const destMode = $("#bDest").value;
  const destination = destMode === "chosen" ? $("#bDestPath").value.trim() : "";
  if (destMode === "chosen" && !destination){ $("#bMsg").textContent = "Choose a folder to save into."; return; }
  if (destination) store.set("exportFolder", destination);
  const photos = $("#bPhotosRow").style.display !== "none" && $("#bPhotos").checked;
  const body = {
    ids, format: $("#bFormat").value,
    preset: look === "__current" ? "" : look,
    params: look === "__current" ? S.params : null,
    paramsById, comp: comp() === "1",
    denoise: +$("#nr").value, space: $("#cspace").value, destination, photos,
    look: batchLookName(look),
  };
  BATCH.running = true;
  $("#bStart").disabled = true; $("#bStart").textContent = "Exporting…";
  $("#bStop").style.display = "";
  BATCH.ctl = new AbortController();
  let res;
  try {
    res = await fetch("/api/export/batch", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body), signal: BATCH.ctl.signal});
  } catch {
    if (run !== BATCH.run) return;
    BATCH.running = false; BATCH.ctl = null;
    $("#bStart").disabled = false; $("#bStart").textContent = batchButtonText();
    $("#bStop").style.display = "none";
    return;
  }
  if (!res.ok){
    if (run !== BATCH.run) return;
    $("#bMsg").textContent = await res.text();
    BATCH.running = false; BATCH.ctl = null;
    $("#bStart").disabled = false; $("#bStart").textContent = batchButtonText();
    $("#bStop").style.display = "none";
    return;
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", errors = [], last = "", doneLine = null;
  try {
    for (;;){
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let nl;
      while ((nl = buf.indexOf(String.fromCharCode(10))) >= 0){
        const line = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        if (line.done){ doneLine = line; }
        else {
          $("#bProg div").style.width = (100 * line.i / line.n) + "%";
          $("#bMsg").textContent = `${line.i}/${line.n} ${line.name || ""}`;
          if (line.error) errors.push(`${line.name || "?"}: ${line.error}`);
          if (line.path) last = line.path;
        }
      }
    }
  } catch {}
  if (run !== BATCH.run) return; // the dialog was closed meanwhile
  BATCH.ctl = null; BATCH.running = false;
  $("#bStop").style.display = "none";
  if (doneLine){
    let msg = `Done: ${doneLine.ok} exported${doneLine.failed ? `, ${doneLine.failed} failed` : ""}.`;
    if (doneLine.photos) msg += ` ${doneLine.photos} added to Apple Photos (${esc(doneLine.photosAlbum)}).`;
    if (doneLine.photosError) msg += `<br>Photos: ${esc(doneLine.photosError)}`;
    if (last) msg += ` <a id="bReveal">Show in folder</a>`;
    if (errors.length) msg += `<br>${errors.slice(0, 3).map(esc).join("<br>")}`;
    $("#bMsg").innerHTML = msg;
    if ($("#bReveal")) $("#bReveal").onclick = () => revealInFolder(last);
    $("#bProg div").style.width = "100%";
    BATCH.done = true;
    $("#bStart").disabled = false; $("#bStart").textContent = "Done";
  } else {
    $("#bStart").disabled = false; $("#bStart").textContent = batchButtonText();
  }
}

function batchClose(){
  if (BATCH.ctl){ BATCH.ctl.abort(); BATCH.ctl = null; toast("Export stopped. Files already finished are kept.", 5000); }
  BATCH.run++;
  BATCH.running = false; BATCH.done = false;
  $("#batch").classList.remove("on");
}

// ---------- publish ----------
// Make one JPEG at a site's size from the current look, then open the folder
// and the site's upload page. The crop frame is shown before Publish can use
// it; a shape that does not fit is never cropped silently.
const PUB = {sites: null, ids: [], crop: null, drag: null, busy: false, ctl: null, run: 0};

function publishSite(){
  return PUB.sites?.find(s => s.id === $("#pubSite").value) || null;
}
function publishTargets(){
  const ids = S.photos.filter(p => !p.unsupported && S.sel.has(p.id)).map(p => p.id);
  if (ids.length) return ids;
  return S.photo ? [S.photo.id] : [];
}
function publishLook(){
  const p = current();
  return {preset: p && !dirty() ? p.id : "", params: (!p || dirty()) ? S.params : null};
}
function publishSiteNote(){
  const site = publishSite();
  $("#pubSiteNote").textContent = site ? site.note : "";
}
function publishPreview(){
  const site = publishSite();
  if (!site || !S.photo) return;
  const look = publishLook();
  const u = renderURL({w: 900, ...(look.preset ? {preset: look.preset} : {params: look.params})}) + "&_=" + Date.now();
  const img = $("#pubImg");
  img.onload = () => publishLayout(true);
  img.onerror = () => { $("#pubCropNote").textContent = "The preview could not be made."; };
  img.src = u;
}
// publishLayout sizes the crop frame to the site's shape. reset re-centres it
// when the destination changes; dragging calls it with false to keep the spot.
function publishLayout(reset){
  const img = $("#pubImg"), site = publishSite();
  if (!img.naturalWidth || !site) return;
  const iw = img.clientWidth, ih = img.clientHeight;
  let need = false;
  if (site.w && site.h){
    const a = img.naturalWidth / img.naturalHeight, t = site.w / site.h;
    need = Math.abs(a - t) > 0.005;
    if (need && (reset || !PUB.crop)){
      const cw = a > t ? t / a : 1;
      const ch = a > t ? 1 : a / t;
      PUB.crop = {x: (1 - cw) / 2, y: (1 - ch) / 2, w: cw, h: ch};
    }
    if (!need) PUB.crop = null;
  } else {
    PUB.crop = null;
  }
  const frame = $("#pubCrop");
  frame.style.display = need ? "block" : "none";
  if (need && PUB.crop){
    const c = PUB.crop;
    frame.style.left = (c.x * iw) + "px"; frame.style.top = (c.y * ih) + "px";
    frame.style.width = (c.w * iw) + "px"; frame.style.height = (c.h * ih) + "px";
  }
  $("#pubCropNote").textContent = need
    ? "This photo's shape does not fit. Drag the frame (or click the photo) to choose what stays; only what is inside is saved."
    : (site.w ? "This photo already has the destination's shape." : "The photo keeps its own shape; no crop.");
  $("#pubAllRow").style.display = need && PUB.ids.length > 1 ? "" : "none";
}
function publishCropInit(){
  const wrap = $("#pubPreviewWrap");
  wrap.addEventListener("pointerdown", e => {
    if (!PUB.crop || $("#pubCrop").style.display === "none") return;
    const wr = wrap.getBoundingClientRect();
    PUB.drag = {mx: e.clientX, my: e.clientY, c: {...PUB.crop}, wr};
    if (e.target !== $("#pubCrop")){
      const x = (e.clientX - wr.left) / wr.width, y = (e.clientY - wr.top) / wr.height;
      PUB.crop.x = Math.max(0, Math.min(1 - PUB.crop.w, x - PUB.crop.w / 2));
      PUB.crop.y = Math.max(0, Math.min(1 - PUB.crop.h, y - PUB.crop.h / 2));
      PUB.drag = {mx: e.clientX, my: e.clientY, c: {...PUB.crop}, wr};
      publishLayout(false);
    }
    try { wrap.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
  });
  wrap.addEventListener("pointermove", e => {
    const d = PUB.drag;
    if (!d || !PUB.crop) return;
    const dx = (e.clientX - d.mx) / d.wr.width, dy = (e.clientY - d.my) / d.wr.height;
    PUB.crop.x = Math.max(0, Math.min(1 - PUB.crop.w, d.c.x + dx));
    PUB.crop.y = Math.max(0, Math.min(1 - PUB.crop.h, d.c.y + dy));
    publishLayout(false);
  });
  window.addEventListener("pointerup", () => { PUB.drag = null; });
  window.addEventListener("resize", () => { if ($("#publishDlg").classList.contains("on")) publishLayout(false); });
}

async function publishOpen(){
  if (!S.photo){ toast("Pick a photo first.", 4000); return; }
  if (!S.params){ S.base = {...NEUTRAL}; S.params = {...NEUTRAL}; } // no look opened yet
  PUB.ids = publishTargets();
  if (!PUB.ids.length){ toast("Pick a photo first.", 4000); return; }
  if (!PUB.sites){
    try {
      const d = await (await fetch("/api/publish/sites")).json();
      PUB.sites = d.sites || [];
      $("#pubMeta").textContent = d.keepNote || "";
    } catch { PUB.sites = []; }
  }
  if (!PUB.sites.length){ toast("Could not read the website sizes.", 6000); return; }
  const sel = $("#pubSite");
  if (!sel.options.length){
    sel.innerHTML = PUB.sites.map(s => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("");
    const saved = store.get("publishSite", "instagram-portrait");
    if (PUB.sites.some(s => s.id === saved)) sel.value = saved;
    sel.onchange = () => { store.set("publishSite", sel.value); PUB.crop = null; publishSiteNote(); publishLayout(true); };
  }
  const site = publishSite();
  $("#pubCount").textContent = `${PUB.ids.length} photo${PUB.ids.length === 1 ? "" : "s"} with the current look (${lookName()}).`;
  $("#pubSiteNote").textContent = site ? site.note : "";
  $("#pubGps").checked = false;
  $("#pubAll").checked = true;
  $("#pubProg div").style.width = "0";
  $("#pubMsg").textContent = "";
  $("#pubGo").textContent = "Save";
  $("#pubGo").disabled = false;
  PUB.busy = false; PUB.done = false; PUB.ctl = null; PUB.crop = null;
  $("#publishDlg").classList.add("on");
  publishPreview();
}

async function publishStart(){
  if (PUB.busy) return;
  const site = publishSite();
  if (!site){ $("#pubMsg").textContent = "Choose a destination."; return; }
  if (!$("#pubImg").naturalWidth){ $("#pubMsg").textContent = "The preview is still loading."; return; }
  const crop = PUB.crop;
  const crops = {};
  if (crop){
    if (PUB.ids.length === 1 || $("#pubAll").checked){
      for (const id of PUB.ids) crops[id] = crop;
    } else {
      crops[S.photo.id] = crop;
    }
  }
  const look = publishLook();
  const body = {
    ids: PUB.ids, site: site.id, look: lookName(),
    preset: look.preset, params: look.params, paramsById: {},
    comp: comp() === "1", denoise: +$("#nr").value,
    crops, keepGps: $("#pubGps").checked,
  };
  PUB.busy = true;
  $("#pubGo").disabled = true; $("#pubGo").textContent = "Saving…";
  $("#pubMsg").textContent = "Rendering " + (PUB.ids.length === 1 ? "the photo" : PUB.ids.length + " photos") + "…";
  PUB.ctl = new AbortController();
  const run = ++PUB.run;
  let res;
  try {
    res = await fetch("/api/publish", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body), signal: PUB.ctl.signal});
  } catch {
    if (run !== PUB.run) return;
    PUB.busy = false; PUB.ctl = null;
    $("#pubGo").disabled = false; $("#pubGo").textContent = "Save";
    return;
  }
  if (!res.ok){
    if (run !== PUB.run) return;
    $("#pubMsg").textContent = await res.text();
    PUB.busy = false; PUB.ctl = null;
    $("#pubGo").disabled = false; $("#pubGo").textContent = "Save";
    return;
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", errors = [], last = "", doneLine = null;
  try {
    for (;;){
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream:true});
      let nl;
      while ((nl = buf.indexOf(String.fromCharCode(10))) >= 0){
        const line = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        if (line.done) doneLine = line;
        else {
          $("#pubProg div").style.width = (100 * line.i / line.n) + "%";
          $("#pubMsg").textContent = `${line.i}/${line.n} ${line.name || ""}`;
          if (line.error) errors.push(`${line.name || "?"}: ${line.error}`);
          if (line.path) last = line.path;
        }
      }
    }
  } catch {}
  if (run !== PUB.run) return;
  PUB.busy = false; PUB.ctl = null;
  $("#pubGo").disabled = false;
  if (doneLine){
    let msg = `Done: ${doneLine.ok} saved${doneLine.failed ? `, ${doneLine.failed} not saved` : ""}.`;
    if (doneLine.next) msg += ` <b>${esc(doneLine.next)}</b>`;
    if (last) msg += ` <a id="pubReveal">Show in folder</a>`;
    if (errors.length) msg += `<br>${errors.slice(0, 3).map(esc).join("<br>")}`;
    $("#pubMsg").innerHTML = msg;
    if ($("#pubReveal")) $("#pubReveal").onclick = () => revealInFolder(last);
    $("#pubProg div").style.width = "100%";
    $("#pubGo").textContent = "Done";
    PUB.done = true;
  } else {
    $("#pubGo").textContent = "Save";
  }
}

function publishClose(){
  if (PUB.ctl){ PUB.ctl.abort(); PUB.ctl = null; }
  PUB.run++;
  PUB.busy = false;
  PUB.done = false;
  $("#publishDlg").classList.remove("on");
}

// ---------- import from card ----------
const CARD = {settings: null, cards: [], root: "", scan: null, ctl: null};

async function cardDetect(){
  try {
    const d = await (await fetch("/api/card/detect")).json();
    CARD.settings = d.settings || null;
    CARD.cards = d.cards || [];
  } catch { CARD.settings = null; CARD.cards = []; }
  paintSelection();
  return CARD.settings;
}

function fmtBytes(n){
  if (n >= 1e9) return (n / 1e9).toFixed(1) + " GB";
  if (n >= 1e6) return Math.round(n / 1e6) + " MB";
  if (n >= 1e3) return Math.round(n / 1e3) + " KB";
  return n + " bytes";
}

// The header button: after the one-time setup, one click starts the copy.
async function importFromCard(){
  await cardDetect();
  const ready = CARD.settings?.library && CARD.cards.length === 1 && CARD.cards[0].new > 0;
  if (ready){
    CARD.root = CARD.cards[0].root;
    await openCardDialog(true);
    cardStart();
    return;
  }
  openCardDialog(true);
}

async function openCardDialog(skipDetect){
  if (!skipDetect) await cardDetect();
  const s = CARD.settings || {};
  const darwin = s.platform === "darwin";
  $("#cardPhotosRow").style.display = darwin ? "" : "none";
  $("#cardICloudRow").style.display = darwin ? "" : "none";
  $("#cardPhotos").checked = !!s.photosApp && darwin;
  $("#cardICloud").checked = !!s.icloud && darwin;
  $("#cardLibrary").value = s.library || s.suggested || "";
  $("#cardLibrary").placeholder = s.suggested || "Where the originals are copied";
  $("#cardLibNote").textContent = "Your card is only read. The originals are copied once into a folder named by the day they were taken. A file already in the library is skipped, never replaced.";
  const roots = CARD.cards.map(c => c.root);
  if (CARD.root && !roots.includes(CARD.root)) roots.push(CARD.root);
  $("#cardRoot").innerHTML = roots.length
    ? roots.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join("")
    : `<option value="">Choose a card or a folder…</option>`;
  for (const c of CARD.cards){
    const o = [...$("#cardRoot").options].find(x => x.value === c.root);
    if (o) o.textContent = `${c.root} (${c.new} new)`;
  }
  $("#cardRoot").value = CARD.root || roots[0] || "";
  $("#cardStatus").textContent = CARD.cards.length
    ? `Card found: ${CARD.cards[0].root}`
    : "No card found. Choose the card or a folder that holds a DCIM folder.";
  $("#cardProg div").style.width = "0";
  $("#cardMsg").textContent = "";
  $("#cardStart").disabled = false;
  $("#cardStop").style.display = "none";
  $("#cardDlg").classList.add("on");
  if ($("#cardRoot").value) await cardScan();
  else $("#cardScan").textContent = "Choose a card or a folder to see what is new.";
}

async function cardScan(){
  const root = $("#cardRoot").value;
  if (!root){ $("#cardScan").textContent = "Choose a card or a folder first."; return; }
  CARD.root = root;
  $("#cardScan").textContent = "Looking at the card…";
  try {
    const res = await fetch("/api/card/scan", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({root})});
    if (!res.ok){ $("#cardScan").textContent = await res.text(); return; }
    CARD.scan = await res.json();
    const s = CARD.scan;
    $("#cardScan").textContent = `${s.new} new photo${s.new === 1 ? "" : "s"} (${fmtBytes(s.bytes)})` +
      (s.already ? `, ${s.already} already in the library` : "") +
      (s.names.length ? `: ${s.names.join(", ")}${s.new > s.names.length ? " …" : ""}` : ".");
    $("#cardStart").textContent = s.new ? `Import ${s.new} photo${s.new === 1 ? "" : "s"}` : "Nothing new to import";
    $("#cardStart").disabled = s.new === 0;
    if ($("#cardICloud").checked) $("#cardLibNote").textContent = `iCloud Drive may keep these ${fmtBytes(s.bytes)} in the cloud: they are downloaded as they are copied.`;
  } catch (e) { $("#cardScan").textContent = "Could not read the card: " + e.message; }
}

async function cardSaveSettings(){
  const library = $("#cardLibrary").value.trim();
  const body = {library, photosApp: $("#cardPhotos").checked, icloud: $("#cardICloud").checked};
  const res = await fetch("/api/card/settings", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body)});
  if (!res.ok) throw new Error(await res.text());
  CARD.settings = await res.json();
}

async function cardStart(){
  try { await cardSaveSettings(); } catch (e) { $("#cardMsg").textContent = "Could not save the settings: " + e.message; return; }
  const root = $("#cardRoot").value, library = CARD.settings.library;
  if (!root || !library){ $("#cardMsg").textContent = "Choose a card and a library folder first."; return; }
  $("#cardStart").disabled = true; $("#cardStop").style.display = "";
  $("#cardProg div").style.width = "0"; $("#cardMsg").textContent = "Copying…";
  CARD.ctl = new AbortController();
  let res;
  try {
    res = await fetch("/api/card/import", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({root, library}), signal: CARD.ctl.signal});
  } catch { $("#cardStart").disabled = false; $("#cardStop").style.display = "none"; return; }
  if (!res.ok){ $("#cardMsg").textContent = await res.text(); $("#cardStart").disabled = false; $("#cardStop").style.display = "none"; return; }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", errors = [], doneLine = null;
  try {
    for (;;){
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let nl;
      while ((nl = buf.indexOf(String.fromCharCode(10))) >= 0){
        const line = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        if (line.done) doneLine = line;
        else {
          $("#cardProg div").style.width = line.n ? (100 * line.i / line.n) + "%" : "0";
          $("#cardMsg").textContent = `${line.i}/${line.n} ${line.name || ""}`;
          if (line.error) errors.push(`${line.name || "?"}: ${line.error}`);
        }
      }
    }
  } catch {}
  CARD.ctl = null;
  $("#cardStart").disabled = false; $("#cardStop").style.display = "none";
  if (doneLine){
    let msg = `${doneLine.copied} copied${doneLine.failed ? `, ${doneLine.failed} failed` : ""}${doneLine.skipped ? `, ${doneLine.skipped} already there` : ""}.`;
    if (doneLine.cancelled) msg = `Stopped. ${doneLine.copied} complete cop${doneLine.copied === 1 ? "y" : "ies"} kept.`;
    if (errors.length) msg += `<br>${errors.slice(0, 3).map(esc).join("<br>")}`;
    $("#cardMsg").innerHTML = msg;
    if (doneLine.copied > 0){
      await loadPhotos();
      const ids = (doneLine.ids || []).filter(id => S.photos.some(p => p.id === id));
      if (ids.length){
        S.sel = new Set(ids); S.selAnchor = ids[0];
        selectPhoto(ids[0]);
        paintSelection();
        toast(`${ids.length} photo${ids.length === 1 ? "" : "s"} copied and selected. Choose a look, then press Export.`, 8000);
        setTimeout(() => batchOpen("selected"), 400);
      }
    }
  }
}

function cardClose(){
  if (CARD.ctl){ CARD.ctl.abort(); CARD.ctl = null; }
  $("#cardDlg").classList.remove("on");
}

// ---------- before/after, histogram, clipping ----------
const VIEW = {split: store.get("split", false), clip: store.get("clip", false), splitX: 0.5, tag: "", scope: store.get("scope", "histo"), origToggle: false};
let SCOPE_BUF = null;

// Places an overlay exactly over the displayed photo (#big is centred in #stage).
// shown is the element showing the photo: the GPU canvas or #big.
const shown = () => $("#stage").classList.contains("gpu") ? $("#bigGL") : $("#big");
function fitOver(el){
  const b = shown();
  el.style.left = b.offsetLeft + "px"; el.style.top = b.offsetTop + "px";
  el.style.width = b.clientWidth + "px"; el.style.height = b.clientHeight + "px";
}

function layoutSplit(){
  const o = $("#bigOrig"), b = shown(), line = $("#splitLine");
  fitOver(o);
  o.style.clipPath = `inset(0 ${(1 - VIEW.splitX) * 100}% 0 0)`;
  line.style.left = (b.offsetLeft + b.clientWidth * VIEW.splitX - 1) + "px";
  line.style.top = b.offsetTop + "px"; line.style.height = b.clientHeight + "px";
  // The clipping marks belong to the preset side only.
  $("#clipCv").style.clipPath = VIEW.split ? `inset(0 0 0 ${VIEW.splitX * 100}%)` : "";
}

function setView(){
  $("#stage").classList.toggle("split", VIEW.split);
  $("#stage").classList.toggle("clip", VIEW.clip);
  $("#splitBtn").classList.toggle("on", VIEW.split);
  $("#clipBtn").classList.toggle("on", VIEW.clip);
  store.set("split", VIEW.split); store.set("clip", VIEW.clip);
  if (typeof syncOrigImg === "function") syncOrigImg();
  if (VIEW.clip && SCOPE_BUF) paintClipOverlay(SCOPE_BUF);
  layoutSplit(); fitOver($("#clipCv"));
  setTag();
}

function setTag(){
  const t = VIEW.split && VIEW.tag !== "CAMERA ORIGINAL" ? `◀ original | ${VIEW.tag || "neutral"} ▶` : VIEW.tag;
  $("#stageTag").textContent = t || "";
  $("#stageTag").style.display = t ? "" : "none";
}

function paintClipOverlay(buf){
  const {w, h, px} = buf;
  const clip = $("#clipCv"); clip.width = w; clip.height = h;
  const ccx = clip.getContext("2d"), mask = ccx.createImageData(w, h), m = mask.data;
  for (let i = 0; i < px.length; i += 4){
    const r = px[i], g = px[i+1], bl = px[i+2];
    if (r >= 254 || g >= 254 || bl >= 254){ m[i] = 255; m[i+1] = 30; m[i+2] = 30; m[i+3] = 200; }
    else if (r <= 2 && g <= 2 && bl <= 2){ m[i] = 40; m[i+1] = 110; m[i+2] = 255; m[i+3] = 200; }
  }
  ccx.putImageData(mask, 0, 0);
}

// Scopes + clipping, measured on the rendered image itself.
function afterBig(){
  const b = shown(), bw = b.naturalWidth ?? b.width, bh = b.naturalHeight ?? b.height;
  if (!bw) return;
  const w = Math.min(bw, 800), h = Math.round(bh * w / bw);
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const cx = cv.getContext("2d", {willReadFrequently: true});
  cx.drawImage(b, 0, 0, w, h);
  const px = cx.getImageData(0, 0, w, h).data;
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let hi = 0, lo = 0;
  for (let i = 0; i < px.length; i += 4){
    const r = px[i], g = px[i+1], bl = px[i+2];
    hist[0][r]++; hist[1][g]++; hist[2][bl]++; hist[3][Math.round(0.2126*r + 0.7152*g + 0.0722*bl)]++;
    if (r >= 254 || g >= 254 || bl >= 254) hi++;
    else if (r <= 2 && g <= 2 && bl <= 2) lo++;
  }
  SCOPE_BUF = {w, h, px, hist};
  if (VIEW.clip) paintClipOverlay(SCOPE_BUF);
  const n = px.length / 4;
  drawScope();
  if (typeof drawCurveUI === "function") drawCurveUI();
  const hiPct = 100 * hi / n, loPct = 100 * lo / n;
  $("#ledHi")?.classList.toggle("hot", hiPct >= 1.0);
  $("#ledLo")?.classList.toggle("hot", loPct >= 2.0);
  $("#clipInfo").textContent = `HI ${hiPct.toFixed(1)}% · LO ${loPct.toFixed(1)}%`;
  setView();
}

function setScope(mode){
  VIEW.scope = mode;
  store.set("scope", mode);
  document.querySelectorAll(".scopeTab").forEach(b => b.classList.toggle("on", b.dataset.scope === mode));
  drawScope();
}

function drawScope(){
  if (!SCOPE_BUF) return;
  const cv = $("#histo"), dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.max(256, Math.round((cv.clientWidth || 256) * dpr));
  const ch = Math.max(80, Math.round((cv.clientHeight || 80) * dpr));
  if (cv.width !== cw || cv.height !== ch){ cv.width = cw; cv.height = ch; }
  if (VIEW.scope === "wave") drawWaveform(cv, SCOPE_BUF, false);
  else if (VIEW.scope === "parade") drawWaveform(cv, SCOPE_BUF, true);
  else drawHisto(cv, SCOPE_BUF.hist);
}

function drawGraticule(c, cw, ch){
  c.strokeStyle = "rgba(255,255,255,.08)";
  c.lineWidth = 1;
  c.beginPath();
  for (const f of [0.25, 0.5, 0.75]){ const y = Math.round(ch * f) + 0.5; c.moveTo(0, y); c.lineTo(cw, y); }
  c.stroke();
}

function drawHisto(cv, hist){
  const c = cv.getContext("2d"), cw = cv.width, ch = cv.height;
  c.clearRect(0, 0, cw, ch);
  drawGraticule(c, cw, ch);
  // Ignore the end bins when scaling, so a clipped spike doesn't flatten the rest.
  let top = 1;
  for (const h of hist) for (let i = 2; i < 254; i++) top = Math.max(top, h[i]);
  const colors = ["rgba(255,80,80,.55)", "rgba(80,220,100,.55)", "rgba(90,150,255,.55)", "rgba(230,230,230,.48)"];
  c.globalCompositeOperation = "lighter";
  hist.forEach((h, k) => {
    c.fillStyle = colors[k];
    c.beginPath(); c.moveTo(0, ch);
    for (let i = 0; i < 256; i++) c.lineTo(i * cw / 255, ch - Math.min(ch, ch * h[i] / top));
    c.lineTo(cw, ch); c.closePath(); c.fill();
  });
  c.globalCompositeOperation = "source-over";
}

function drawWaveform(cv, buf, parade){
  const c = cv.getContext("2d"), cw = cv.width, ch = cv.height;
  c.clearRect(0, 0, cw, ch);
  drawGraticule(c, cw, ch);
  const {w, h, px} = buf;
  const img = c.createImageData(cw, ch), d = img.data;
  const stepY = Math.max(1, Math.floor(h / 160));
  const stepX = Math.max(1, Math.floor(w / (parade ? 180 : 320)));
  const gain = Math.max(10, Math.min(48, Math.round(420 / Math.max(1, (h / stepY)))));
  const third = Math.floor(cw / 3);
  for (let y = 0; y < h; y += stepY){
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += stepX){
      const o = rowOff + x * 4;
      const r = px[o], g = px[o+1], bl = px[o+2];
      if (parade){
        const bx = Math.min(third - 1, Math.floor(x * third / w));
        const yr = ch - 1 - Math.floor(r * (ch - 1) / 255);
        const yg = ch - 1 - Math.floor(g * (ch - 1) / 255);
        const yb = ch - 1 - Math.floor(bl * (ch - 1) / 255);
        const ir = (yr * cw + bx) * 4;
        const ig = (yg * cw + third + bx) * 4;
        const ib = (yb * cw + third * 2 + bx) * 4;
        d[ir] = Math.min(255, d[ir] + gain); d[ir+1] = Math.min(255, d[ir+1] + (gain>>2)); d[ir+3] = 255;
        d[ig+1] = Math.min(255, d[ig+1] + gain); d[ig] = Math.min(255, d[ig] + (gain>>2)); d[ig+3] = 255;
        d[ib+2] = Math.min(255, d[ib+2] + gain); d[ib+1] = Math.min(255, d[ib+1] + (gain>>2)); d[ib+3] = 255;
      } else {
        const bx = Math.min(cw - 1, Math.floor(x * cw / w));
        const lum = Math.round(0.2126*r + 0.7152*g + 0.0722*bl);
        const yl = ch - 1 - Math.floor(lum * (ch - 1) / 255);
        const il = (yl * cw + bx) * 4;
        d[il] = Math.min(255, d[il] + gain);
        d[il+1] = Math.min(255, d[il+1] + Math.round(gain * 0.9));
        d[il+2] = Math.min(255, d[il+2] + Math.round(gain * 0.65));
        d[il+3] = 255;
      }
    }
  }
  c.putImageData(img, 0, 0);
  drawGraticule(c, cw, ch);
}

function updateCursorRGB(e){
  const el = $("#cursorRGB");
  if (!el || !SCOPE_BUF){ return; }
  const b = shown(), r = b.getBoundingClientRect();
  if (!r.width || !r.height || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom){
    el.textContent = ""; return;
  }
  const x = Math.min(SCOPE_BUF.w - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * SCOPE_BUF.w)));
  const y = Math.min(SCOPE_BUF.h - 1, Math.max(0, Math.floor((e.clientY - r.top) / r.height * SCOPE_BUF.h)));
  const o = (y * SCOPE_BUF.w + x) * 4;
  el.textContent = `R ${SCOPE_BUF.px[o]} · G ${SCOPE_BUF.px[o+1]} · B ${SCOPE_BUF.px[o+2]}`;
}

// ---------- .foveonlook: one file, the whole look ----------
// Export sends the app's own look (SPP values + film, push, paper, darkroom,
// lens, layer) as one plain JSON file. Import reads the local file, posts its
// bytes to the app, and the app checks every field before writing anything;
// it never replaces an existing preset, asks for another name instead.
function lookExport(){
  if (!S.photo || !S.params){ toast("Open a photo first.", 4000); return; }
  const p = current(), u = new URLSearchParams();
  if (p && !dirty()) u.set("preset", p.id); else u.set("p", JSON.stringify(S.params));
  u.set("name", lookName());
  u.set("id", S.photo.id);
  u.set("camera", S.photo.camera || "");
  const a = document.createElement("a");
  a.href = "/api/look/export?" + u;
  a.download = "";
  document.body.appendChild(a); a.click(); a.remove();
}
async function importLookText(text, name){
  let res;
  try {
    res = await fetch("/api/look/import" + (name ? "?name=" + encodeURIComponent(name) : ""),
      {method:"POST", headers:{"Content-Type":"application/json"}, body:text});
  } catch (e) { toast("Could not reach the app: " + esc(e.message), 8000); return null; }
  if (res.status === 409){
    const why = await res.text();
    const base = (() => { try { return JSON.parse(text).name || "Imported look"; } catch { return "Imported look"; } })();
    const other = prompt(why + "\n\nImport it under another name:", base + " (imported)");
    if (!other) return null;
    return importLookText(text, other.trim());
  }
  if (!res.ok){ toast("Import refused: " + esc(await res.text()), 12000); return null; }
  const data = await res.json();
  S.presets = data.presets || S.presets;
  await loadPresets(false);
  refreshList();
  toast(`Imported <b>${esc(data.imported || "")}</b> into <b>${esc(data.savedTo || "")}</b>`, 8000);
  return data;
}
async function importLookFile(file){
  if (!file) return;
  if (file.size > 1024 * 1024){ toast("That file is too large to be a look.", 6000); return; }
  const text = await file.text();
  await importLookText(text, "");
}

async function savePreset(){
  const p = current();
  const cam = S.photo.camera || "";
  const suggested = p ? p.name.replace(/\s*\(FL\)$/, "") + " (FL)" : `[MY]${cam ? "["+cam+"]" : ""} New preset`;
  const name = prompt("Preset name (the name shown in the preset list):", suggested);
  if (!name) return;
  const res = await fetch("/api/presets", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({name, camera: (p && p.camera) || cam, params: S.params})});
  if (!res.ok){ toast("Saving failed: " + esc(await res.text())); return; }
  const data = await res.json();
  S.presets = data.presets; await loadPresets(false); refreshList();
  const i = S.list.findIndex(x => x.name === name);
  toast(`Saved to <b>${esc(data.savedTo)}</b>`, 7000);
  if (i >= 0) openDetail(i);
}

let CAPS = {rawTool: false};
async function capsInit(){
  try { CAPS = await (await fetch("/api/caps")).json(); } catch {}
  exportButtons();
}
function exportButtons(){
  $("#exportDng").style.display = CAPS.rawTool && S.photo?.kind === "x3f" ? "" : "none";
  // NR only matters when the export comes from the raw data.
  $("#nrLab").style.display = CAPS.rawTool && ACC.on && S.photo?.accurate ? "" : "none";
}

// lookName is the plain name of the look on screen, for export file names:
// the preset's own name, or Neutral / Edited / Original when no preset names
// the result. "nr3" and "(tuned)" belong to the app's internals, not to a
// file the owner has to recognize later.
function lookName(){
  const p = current();
  if (S.idx === -2) return "Original";
  if (dirty()) return p ? p.name + " Edited" : "Edited";
  return p ? p.name : "Neutral";
}

async function exportImage(format, destination, space){
  const p = current();
  const labelFmt = format === "tiff" ? "16-bit TIFF" : format === "png" ? "PNG" : format === "dng" ? "16-bit DNG" : "JPEG";
  toast(format === "rawdng" ? "Converting the raw data to DNG (can take up to about 30 seconds on Merrill and Quattro files)…"
                         : `Saving ${labelFmt}…`, 60000);
  const quality = +($("#expQuality")?.value || 95);
  const maxEdge = +($("#expMaxEdge")?.value || 0);
  const body = {format, id: S.photo.id, preset: p && !dirty() ? p.id : "", params: (!p || dirty()) && S.idx !== -2 ? S.params : null, comp: comp() === "1" && S.idx !== -2, denoise: +$("#nr").value, space: space || $("#cspace").value, destination: destination || "", look: lookName(), quality, maxEdge};
  let res;
  try {
    res = await fetch("/api/export", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body)});
  } catch {
    toast("Could not reach the app to save the picture.", 9000);
    return null;
  }
  if (!res.ok){ toast("Could not save the picture: " + esc(await res.text()), 9000); return null; }
  const {path, lut} = await res.json();
  toast(`Saved: ${esc(path)}${lut ? `<br>+ the look as a LUT for your raw editor: ${esc(lut.split(/[\\/]/).pop())}` : ""} <a id="reveal">Show in folder</a>`, 9000);
  $("#reveal").onclick = () => revealInFolder(path);
  return {path, lut};
}

async function writeXMPSidecars(){
  const ids = S.sel.size ? [...S.sel] : (S.photo ? [S.photo.id] : []);
  if (!ids.length){ toast("Pick a photo first.", 3500); return; }
  const p = current();
  const body = {ids, preset: p && !dirty() ? p.id : "", params: (!p || dirty()) && S.idx !== -2 ? S.params : null, look: lookName()};
  const res = await fetch("/api/xmp", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body)});
  if (!res.ok){ toast("Writing XMP failed: " + esc(await res.text()), 6000); return; }
  const d = await res.json();
  toast(`Wrote ${d.ok} XMP sidecar${d.ok === 1 ? "" : "s"}${d.failed ? ` (${d.failed} failed)` : ""}.`, 5000);
}

// ---------- Finish: one obvious save ----------
const FIN = {busy: false, closed: 0};

function openExportGroup(){
  const grp = document.querySelector('#panel .grp[data-g="export"]');
  if (!grp) return;
  grp.classList.remove("closed");
  GROUPS_CLOSED.delete("export");
  store.set("groupsClosed", [...GROUPS_CLOSED]);
  grp.scrollIntoView({block: "start"});
}
// The one Export button: several photos go to the batch dialog, one to Finish.
function exportOpen(){
  if (CULL.on || S.sel.size > 1){ batchOpen(); return; }
  if (!S.photo){ toast("Pick a photo first.", 4000); return; }
  if (!S.params){ S.base = {...NEUTRAL}; S.params = {...NEUTRAL}; } // no look opened yet
  finishOpen();
}
function finishOpen(){
  if (!S.photo || !S.params) return;
  const p = current(), tuned = dirty();
  $("#finishLook").textContent = "Look: " + (tuned ? "your current settings" : (p ? p.name : "Neutral"));
  const dest = store.get("exportFolder", "");
  $("#finishDest").value = dest ? "chosen" : "";
  $("#finishDestPath").value = dest;
  $("#finishDestRow").style.display = dest ? "flex" : "none";
  $("#finishFormat").value = "jpeg";
  $("#finishSpace").value = "srgb";
  $("#finishMsg").textContent = FIN.busy ? "Saving the picture…"
    : "JPEG at high quality. A file that is already there is never replaced; the new one gets a number.";
  $("#finishGo").textContent = FIN.busy ? "Saving…" : "Save";
  $("#finishGo").disabled = FIN.busy;
  $("#finishDlg").classList.add("on");
}
function finishClose(){
  FIN.closed++;
  $("#finishDlg").classList.remove("on");
}
async function finishSave(){
  if (FIN.busy) return; // a double click must not start a second export
  const format = $("#finishFormat").value, space = $("#finishSpace").value;
  const chosen = $("#finishDest").value === "chosen";
  const dest = chosen ? $("#finishDestPath").value.trim() : "";
  if (chosen && !dest){ $("#finishMsg").textContent = "Choose a folder to save into."; return; }
  if (dest) store.set("exportFolder", dest);
  FIN.busy = true;
  const closedAtStart = FIN.closed;
  $("#finishGo").disabled = true; $("#finishGo").textContent = "Saving…";
  try {
    const saved = await exportImage(format, dest, space);
    // If the dialog was closed while saving, do not close or reword a newer
    // one: the picture is saved and the toast already says where.
    if (FIN.closed !== closedAtStart) return;
    if (saved) finishClose();
    else $("#finishMsg").textContent = "Not saved. The reason is shown at the bottom of the window.";
  } finally {
    FIN.busy = false;
    $("#finishGo").disabled = false; $("#finishGo").textContent = "Save";
    if ($("#finishDlg").classList.contains("on") && $("#finishMsg").textContent === "Saving the picture…")
      $("#finishMsg").textContent = "JPEG at high quality. A file that is already there is never replaced; the new one gets a number.";
  }
}

// finishFiltered is gone: exporting the filtered set is the batch export
// dialog, opened with the filtered scope selected (cull's Export filtered…).
// One export path, one place where scope, format, colour and destination are
// chosen, so nobody has to learn a second dialog to act on a filtered set.

