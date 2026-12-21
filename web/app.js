"use strict";
// ---------- folders & quit ----------
// The folder browser: navigate to a folder instead of typing a ; list.
let FB = {path: "", parent: "", photos: [], presets: ""};
async function editFolders(){
  const cur = await (await fetch("/api/folders")).json();
  FB = {path: "", parent: "", photos: (cur.photos || []).slice(), presets: cur.presets || ""};
  paintFolderChips();
  $("#folderPresets").textContent = FB.presets ? "Presets: " + FB.presets : "No preset folder";
  $("#foldersDlg").classList.add("on");
  await browseTo((cur.photos && cur.photos[0]) || "");
}
function paintFolderChips(){
  $("#folderChips").innerHTML = FB.photos.length
    ? FB.photos.map((p, i) => `<span class="fchip"><span title="${esc(p)}">${esc(p)}</span><button data-i="${i}" title="Remove this folder">×</button></span>`).join("")
    : '<span class="dim">No photo folders yet: navigate and press “Add this folder”.</span>';
  $("#folderChips").querySelectorAll("button[data-i]").forEach(b => b.onclick = () => {
    FB.photos.splice(+b.dataset.i, 1);
    paintFolderChips();
  });
}
async function browseTo(p){
  const r = await fetch("/api/browse?path=" + encodeURIComponent(p || ""));
  if (!r.ok){ $("#folderList").innerHTML = `<div class="fdir"><span class="fn">${esc(await r.text())}</span></div>`; return; }
  const d = await r.json();
  FB.path = d.path;
  FB.parent = d.parent || "";
  $("#folderPath").value = d.path;
  $("#folderRoots").innerHTML = (d.roots || []).map(x => `<button data-p="${esc(x.path)}">${esc(x.name)}</button>`).join("");
  $("#folderRoots").querySelectorAll("button").forEach(b => b.onclick = () => browseTo(b.dataset.p));
  let rows = "";
  if (d.note) rows += `<div class="fdir" style="cursor:default"><span class="fn" style="color:#d9a441">${esc(d.note)}</span></div>`;
  if (d.x3f || d.images) {
    const what = [];
    if (d.x3f) what.push(d.x3f + " X3F");
    if (d.images > d.x3f) what.push((d.images - d.x3f) + " other photos");
    rows += `<div class="fdir" style="cursor:default"><span class="fn">This folder has ${what.join(" and ")}</span></div>`;
  }
  rows += d.dirs.map(x => `<div class="fdir" data-p="${esc(x.path)}"><span class="fn">${esc(x.name)}</span><span class="fc">${x.x3f ? x.x3f + " X3F" : ""}</span></div>`).join("");
  if (!d.dirs.length) rows += '<div class="fdir" style="cursor:default"><span class="fn dim">No subfolders</span></div>';
  $("#folderList").innerHTML = rows;
  $("#folderList").querySelectorAll(".fdir[data-p]").forEach(el => el.onclick = () => browseTo(el.dataset.p));
}
async function saveFolders(){
  if (!FB.photos.length){ toast("Add at least one photo folder", 4000); return; }
  toast("Scanning…", 30000);
  const res = await fetch("/api/folders", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({photos: FB.photos, presets: FB.presets})});
  if (!res.ok){ toast("Could not use those folders: " + esc(await res.text()), 8000); return; }
  const r = await res.json();
  $("#foldersDlg").classList.remove("on");
  await Promise.all([loadPhotos(), loadPresets(false)]);
  refreshList();
  if (!r.photoCount){
    $("#welcomeText").textContent = "There is no .X3F file in those folders. Foveon Lab reads .X3F files from Sigma cameras; check the folder, or use Import from card.";
    toast("No .X3F file in those folders. Nothing was moved or changed.", 8000);
    return;
  }
  selectPhoto(S.photos[0]?.id);
  toast(`Found ${r.photoCount} photos and ${r.presetCount} presets. Saved for next time.`, 6000);
}
$("#foldersClose").onclick = $("#folderCancel").onclick = () => $("#foldersDlg").classList.remove("on");
$("#foldersDlg").onclick = e => { if (e.target.id === "foldersDlg") $("#foldersDlg").classList.remove("on"); };
$("#folderUp").onclick = () => browseTo(FB.parent || FB.path);
$("#folderGo").onclick = () => browseTo($("#folderPath").value);
$("#folderPick").onclick = async () => {
  const b = $("#folderPick"), old = b.textContent;
  b.disabled = true; b.textContent = "Waiting for the dialog…";
  try {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog: " + esc(await r.text()), 8000); return; }
    const {path} = await r.json();
    if (path) await browseTo(path);
  } catch { toast("Could not open the folder dialog", 6000); }
  finally { b.disabled = false; b.textContent = old; }
};
$("#folderPath").onkeydown = e => { if (e.key === "Enter"){ e.preventDefault(); browseTo($("#folderPath").value); } };
$("#folderAddPhoto").onclick = () => {
  if (FB.path && !FB.photos.includes(FB.path)){ FB.photos.push(FB.path); paintFolderChips(); }
};
$("#folderSetPresets").onclick = () => {
  FB.presets = FB.path;
  $("#folderPresets").textContent = "Presets: " + FB.presets;
};
$("#folderSave").onclick = saveFolders;

// ---------- side panels and full screen ----------
// The photo list and the settings panel can be hidden (remembered); full
// screen hides them and the header too, leaving the photo and its bar.
function setSides(list, panel){
  document.body.classList.toggle("noList", !list);
  document.body.classList.toggle("noPanel", !panel);
  $("#listBtn").classList.toggle("on", list);
  $("#panelBtn").classList.toggle("on", panel);
  store.set("sides", {list, panel});
  window.dispatchEvent(new Event("resize"));
}
function sides(){ return {list: !document.body.classList.contains("noList"), panel: !document.body.classList.contains("noPanel")}; }
let preFull = null;
// The layout changes at once; the browser's own full screen is asked for on
// top and may be refused (some windows don't allow it) without harm.
function toggleFull(){
  if (document.body.classList.contains("full")){
    onFull(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    return;
  }
  onFull(true);
  const p = document.documentElement.requestFullscreen?.();
  if (p) p.catch(() => {});
}
function onFull(on){
  if (on && !preFull){ preFull = sides(); document.body.classList.add("full"); setSides(false, false); }
  else if (!on && preFull){ document.body.classList.remove("full"); setSides(preFull.list, preFull.panel); preFull = null; }
  $("#fullBtn").classList.toggle("on", on);
}
function sidesInit(){
  const sd = store.get("sides", {list: true, panel: true});
  setSides(sd.list !== false, sd.panel !== false);
  $("#listBtn").onclick = () => { const v = sides(); setSides(!v.list, v.panel); };
  $("#panelBtn").onclick = () => { const v = sides(); setSides(v.list, !v.panel); };
  $("#fullBtn").onclick = toggleFull;
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) onFull(false); });
}

// ---------- self-update ----------
let updatePolling = false;
async function updateInit(){
  let u;
  try { u = await (await fetch("/api/update")).json(); } catch { return; }
  $("header h1").title = "Foveon Lab " + u.current;
  $("#appVersion").textContent = u.current || "";
  if (u.whatsNew){
    $("#appVersion").style.cursor = "pointer";
    $("#appVersion").title = "What's new in " + u.current;
    $("#appVersion").onclick = () => showWhatsNew(u.current, u.whatsNew);
    if (store.get("seenVersion", "") !== u.current){ store.set("seenVersion", u.current); showWhatsNew(u.current, u.whatsNew); }
  }
  const box = $("#updateBox");
  if (u.enabled && !u.latest && !u.error) setTimeout(updateInit, 10000); // first check still running
  if (u.enabled && !updatePolling){
    // The app is often left open for days: look again now and then and when
    // the window comes back (the server asks GitHub only every few hours).
    updatePolling = true;
    setInterval(updateInit, 15 * 60 * 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) updateInit(); });
  }
  if (!u.available){ box.style.display = "none"; return; }
  const link = `<a href="https://github.com/biopoetic/foveon-lab/releases/tag/${esc(u.latest)}" target="_blank" rel="noopener">${esc(u.latest)}</a>`;
  if (u.canInstall){
    box.innerHTML = `New version ${link}${u.notes ? ` <span style="opacity:.8">: ${esc(u.notes)}</span>` : ""} <button class="primary" id="updateBtn">Update &amp; restart</button>`;
    $("#updateBtn").onclick = () => installUpdate(u.latest);
  } else {
    box.innerHTML = `<span title="${esc(u.reason || "")}">New version ${link}. Download it from GitHub</span>`;
  }
  box.style.display = "";
}

// checkNow asks the server to look for a new release immediately and says in
// the header (and as a toast) what it found.
async function checkNow(){
  const b = $("#updateCheck"), old = b.textContent;
  b.disabled = true; b.textContent = "Checking…";
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
  try {
    const u = await (await fetch("/api/update?check=1", {signal: ctl.signal})).json();
    await updateInit();
    if (!u.enabled) toast("This copy is not an installed release build, so it cannot update itself.", 7000);
    else if (u.error) toast("Could not check for updates: " + esc(u.error), 8000);
    else if (u.available) toast(`Version ${esc(u.latest)} is available. The header has the button.`, 7000);
    else toast(`You are on the latest version (${esc(u.current || "dev")}).`, 4000);
  } catch (e) {
    toast(e.name === "AbortError" ? "The update check timed out." : "Could not check for updates.", 6000);
  } finally { clearTimeout(t); b.disabled = false; b.textContent = old; }
}

// md renders the small Markdown subset used in release notes: ## headings,
// - lists, **bold**, [links](url), ~~struck~~, paragraphs.
function md(text){
  const inline = t => esc(t)
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  let html = "", list = false;
  for (const line of text.split(/\r?\n/)){
    const l = line.trim();
    if (/^- /.test(l)){ if (!list){ html += "<ul>"; list = true; } html += "<li>" + inline(l.slice(2)) + "</li>"; continue; }
    if (list){ html += "</ul>"; list = false; }
    if (!l || l === "---") continue;
    const h = l.match(/^#{1,3} (.*)/);
    html += h ? "<h3>" + inline(h[1]) + "</h3>" : "<p>" + inline(l) + "</p>";
  }
  return html + (list ? "</ul>" : "");
}
function showWhatsNew(ver, text){
  let box = $("#whatsNew");
  if (!box){
    box = document.createElement("div");
    box.id = "whatsNew";
    box.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;z-index:50";
    box.innerHTML = '<div style="background:var(--panel);border:1px solid var(--line);border-radius:8px;max-width:720px;max-height:80vh;overflow:auto;padding:16px 22px;line-height:1.5"><div id="whatsNewBody"></div><div style="text-align:right;margin-top:10px"><button class="primary" id="whatsNewOk">OK</button></div></div>';
    document.body.appendChild(box);
    box.onclick = e => { if (e.target === box) box.remove(); };
  }
  $("#whatsNewBody").innerHTML = md(text) + `<p style="opacity:.7">Foveon Lab ${esc(ver)} · <a href="https://github.com/biopoetic/foveon-lab/releases/tag/${esc(ver)}" target="_blank" rel="noopener">release page</a></p>`;
  $("#whatsNewOk").onclick = () => box.remove();
}

async function installUpdate(latest){
  if (!confirm(`Update Foveon Lab to ${latest} and restart it now?`)) return;
  $("#updateBtn").disabled = true;
  toast("Downloading and installing " + esc(latest) + "…", 120000);
  const res = await fetch("/api/update", {method:"POST"});
  if (!res.ok){ toast("Update failed: " + esc(await res.text()), 10000); $("#updateBtn").disabled = false; return; }
  toast("Restarting…", 60000);
  for (let i = 0; i < 60; i++){
    await new Promise(r => setTimeout(r, 1000));
    try {
      const c = await (await fetch("/api/caps", {cache:"no-store"})).json();
      if (c.version === latest){ location.reload(); return; }
    } catch {}
  }
  toast("Foveon Lab did not come back. Start it again.", 15000);
}

async function allImagesInit(){
  try { $("#allImages").checked = !!(await (await fetch("/api/folders")).json()).allImages; } catch {}
  $("#allImages").onchange = async e => {
    toast("Scanning…", 30000);
    const res = await fetch("/api/allimages", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({on: e.target.checked})});
    if (!res.ok){ toast("Failed: " + esc(await res.text())); return; }
    const r = await res.json();
    const keep = S.photo?.id;
    await loadPhotos();
    refreshList();
    selectPhoto(keep);
    toast(`${r.photoCount} pictures`, 3000);
  };
}

async function quitApp(){
  if (!confirm("Stop Foveon Lab?")) return;
  try { await fetch("/api/quit", {method:"POST"}); } catch {}
  document.body.innerHTML = '<div class="empty" style="padding-top:20vh">Foveon Lab has stopped. You can close this tab.</div>';
}

// ---------- Sigma Photo Pro hand-off ----------
let SPP = {available: false};
async function sppInit(){
  try { SPP = await (await fetch("/api/spp/status")).json(); } catch { SPP = {available: false}; }
  sppButton(); exportButtons();
}
function sppButton(){ $("#sppOpen").style.display = SPP.available && S.photo?.kind === "x3f" ? "" : "none"; }

// Everything Foveon Lab writes into SPP is prefixed [FL], so the user's own
// SPP presets are never overwritten.
function sppName(){
  const p = current();
  if (!p) return "[FL] Neutral" + (dirty() ? " (tuned)" : "");
  const base = p.name.startsWith("[FL] ") ? p.name.slice(5) : p.name;
  return "[FL] " + base + (dirty() ? " (tuned)" : "");
}

async function openInSPP(restart){
  const name = sppName();
  if (restart) toast("Closing Sigma Photo Pro…", 30000);
  const res = await fetch("/api/spp/open", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({id: S.photo.id, name, params: S.params, restart: !!restart})});
  const text = await res.text();
  if (res.status === 409){
    if (restart){ toast(esc(text), 10000); return; }
    // SPP is open: it holds these settings in memory and rewrites them on exit.
    if (confirm("Sigma Photo Pro is open.\n\nClose it and reopen this photo with the preset?\n\nIt is closed normally, the same as clicking its close button, so it can ask about anything unsaved. It is never force-closed.")) openInSPP(true);
    return;
  }
  if (!res.ok){ toast("Could not open the photo in Sigma Photo Pro: " + esc(text), 8000); return; }
  const r = JSON.parse(text);
  toast(`Opening this photo in Sigma Photo Pro with <b>${esc(r.name)}</b>. A copy of its settings is saved in <b>${esc(r.backup)}</b>.`, 9000);
}

// ---------- AI agent ----------
const AI = {status: null, es: null};

async function aiInit(){
  try { AI.status = await (await fetch("/api/agent/status")).json(); } catch { AI.status = {enabled:false, providers:[]}; }
  aiShow();
}

function aiShow(){
  const s = AI.status;
  $("#aiModel").textContent = s.enabled ? `${s.model} @ ${s.host}` : "not connected";
  $("#aiPriv").textContent = s.enabled
    ? `Sends downscaled renders of this photo to ${s.host}. A run is typically 4–8 model calls (~60–100k input tokens; about 1–2 US cents on DeepSeek).`
    : "";
  $("#aiConf").innerHTML = s.enabled
    ? `Connected: <b>${esc(s.model)}</b> @ ${esc(s.host)}${s.keyHint ? " · key " + esc(s.keyHint) : ""}${s.source === "env" ? " (from " + esc(s.keyEnv) + ")" : ""} · <a id="aiChange">Change</a>${s.source === "app" ? ' · <a id="aiRemove">Remove key</a>' : ""}`
    : `Not connected. <a id="aiChange">Connect a provider…</a>`;
  $("#aiChange").onclick = () => aiSetup(true);
  if ($("#aiRemove")) $("#aiRemove").onclick = aiRemove;
  $("#aiStart").disabled = !s.enabled;
  if ($("#aiRate")) $("#aiRate").disabled = !s.enabled;
}

function aiSetup(on){
  const box = $("#aiSetup");
  box.classList.toggle("on", on);
  if (!on) return;
  const s = AI.status, sel = $("#aiProv");
  sel.innerHTML = (s.providers || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  sel.value = s.provider && s.provider !== "" ? s.provider : "deepseek";
  const fill = keepModel => {
    const p = (s.providers || []).find(x => x.id === sel.value) || {};
    const same = keepModel && sel.value === s.provider;
    $("#aiModelIn").value = same ? s.model : (p.model || "");
    $("#aiBase").value = same ? s.baseURL : (p.baseURL || "");
    $("#aiBaseRow").style.display = sel.value === "custom" ? "" : "none";
    $("#aiKey").value = "";
    $("#aiKey").placeholder = same && s.source === "app" ? "leave empty to keep the saved key" : "paste your key";
    $("#aiKeyLink").innerHTML = p.keyURL ? `No key yet? <a href="${esc(p.keyURL)}" target="_blank" rel="noopener">Create one at ${esc(p.name)}</a> (needs an account with a little credit).` : "Any OpenAI-compatible API with image input and tool calling.";
  };
  sel.onchange = () => fill(false);
  fill(true);
  $("#aiSetupMsg").textContent = "The key is saved only on this computer (Foveon Lab's settings file) and sent only to the provider you pick. You pay the provider for what you use.";
  $("#aiKey").focus();
}

async function aiSave(){
  const btn = $("#aiSave");
  btn.disabled = true;
  $("#aiSetupMsg").textContent = "Testing the key with one tiny request…";
  try {
    const res = await fetch("/api/agent/status", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({provider: $("#aiProv").value, key: $("#aiKey").value.trim(), model: $("#aiModelIn").value.trim(), baseURL: $("#aiBase").value.trim()})});
    if (!res.ok){ $("#aiSetupMsg").textContent = await res.text(); return; }
    AI.status = await res.json();
    $("#aiKey").value = "";
    aiSetup(false);
    aiShow();
    toast("AI agent connected: " + esc(AI.status.model), 4000);
  } finally { btn.disabled = false; }
}

async function aiRemove(){
  if (!confirm("Remove the saved API key from this computer?")) return;
  const res = await fetch("/api/agent/status", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({remove: true})});
  if (res.ok){ AI.status = await res.json(); aiShow(); }
}

function aiOpen(){
  $("#aiPanel").classList.add("on");
  if (AI.status && !AI.status.enabled) aiSetup(true);
}
function aiLog(html, cls){
  const d = document.createElement("div");
  d.className = "ev " + (cls||""); d.innerHTML = html;
  $("#aiLog").appendChild(d); d.scrollIntoView({block:"end"});
  return d;
}

function stopAgent(){
  if (AI.es){ AI.es.close(); AI.es = null; }
  $("#aiStart").style.display = ""; $("#aiStop").style.display = "none";
}

function imgURLFor(ref, w){
  return renderURL({w, preset: ref.params ? undefined : ref.presetId, params: ref.params || undefined});
}

function openWithParams(presetId, params){
  let i = S.list.findIndex(p => p.id === presetId);
  if (i < 0){ // not in the current filter: widen it
    S.groups.clear(); S.src = ""; S.q = ""; $("#q").value = ""; $("#srcSel").value = "";
    store.set("groups", []); store.set("src", "");
    refreshList(); drawChips();
    i = S.list.findIndex(p => p.id === presetId);
  }
  openDetail(i);
  if (params){ S.params = {...S.base, ...params}; syncSliders(); renderBig(); }
}

function startAgent(){
  if (!S.photo || !AI.status?.enabled) return;
  stopAgent();
  $("#aiLog").innerHTML = ""; $("#aiUsage").textContent = "";
  $("#aiStart").style.display = "none"; $("#aiStop").style.display = "";
  const photo = S.photo;
  aiLog(`Working on <b>${esc(photo.name)}</b>…`, "status");
  const u = new URLSearchParams({id: photo.id, comp: comp(), dir: $("#aiDir").value});
  if ($("#aiSeries").checked){
    u.set("series", "1");
    aiLog(`Series mode: one look for this photo and up to ${5} others from “${esc(photo.folder)}”, judged on a contact sheet. Afterwards use <b>Batch export…</b> in the editor to apply it to the whole folder.`, "status");
  }
  const es = AI.es = new EventSource("/api/agent?" + u);
  let statusEl = null;
  es.onmessage = m => {
    const e = JSON.parse(m.data);
    if (e.usage) $("#aiUsage").textContent = `tokens in ${e.usage.prompt_tokens.toLocaleString()} · out ${e.usage.completion_tokens.toLocaleString()}`;
    if (e.type !== "status" && statusEl){ statusEl.remove(); statusEl = null; }
    switch (e.type){
      case "status": if (statusEl) statusEl.remove(); statusEl = aiLog(`step ${e.step}: ${esc(e.text)}`, "status"); break;
      case "thinking": aiLog(esc(e.text), "thinking"); break;
      case "say": aiLog(esc(e.text), "say"); break;
      case "tool": aiLog("→ " + esc(e.text), "tool"); break;
      case "images": {
        const box = aiLog('<div class="thumbs"></div>');
        for (const ref of e.images){
          const f = document.createElement("figure");
          f.innerHTML = `<img src="${imgURLFor(ref, 400)}"><figcaption><b>${esc(ref.label)}</b>clip ${ref.stats.clipped}% · mean ${ref.stats.mean} · sat ${ref.stats.saturation}</figcaption>`;
          f.onclick = () => ref.presetId ? openWithParams(ref.presetId, ref.params) : null;
          box.firstChild.appendChild(f);
        }
        break;
      }
      case "final": {
        const r = e.final, p = r.params;
        const d = aiLog(`<div class="final"><h4>✦ ${esc(r.presetName)}</h4>${esc(r.summary)}
          <div class="adj">exp ${p.exposure.toFixed(2)} · con ${p.contrast.toFixed(2)} · shd ${p.blackness.toFixed(2)} · hl ${p.highlight.toFixed(2)} · fill ${p.fillLight.toFixed(2)} · sat ${p.saturation.toFixed(2)} · rgb ${p.r.toFixed(2)}/${p.g.toFixed(2)}/${p.b.toFixed(2)}</div>
          <button class="primary">Open in editor</button></div>`);
        d.querySelector("button").onclick = () => { if (S.photo?.id !== photo.id) selectPhoto(photo.id); openWithParams(r.presetId, p); };
        break;
      }
      case "error": aiLog("Agent failed: " + esc(e.text), "error"); stopAgent(); break;
      case "done": stopAgent(); break;
    }
  };
  // EventSource reconnects on its own; never let it silently start a second run.
  es.onerror = () => { if (AI.es === es){ aiLog("Connection closed.", "status"); stopAgent(); } };
}
// aiCritique asks the AI to rate the photo as edited and say what to improve.
// It sends the finished render, not a contact sheet of presets.
async function aiCritique(){
  if (!S.photo || !AI.status?.enabled) return;
  $("#aiPanel").classList.add("on");
  const box = aiLog("Looking at the photo…", "status");
  try {
    const note = $("#aiDir").value.trim();
    const u = renderURL({w: 1024, params: S.params}).replace("/api/render?", "/api/critique?")
      + (note ? "&note=" + encodeURIComponent(note) : "");
    // The same photo with the same settings and note is the same question:
    // answer it from the last reply instead of paying for it twice.
    let data = CRIT_CACHE.get(u), cached = !!data;
    if (!data){
      const res = await fetch(u);
      if (!res.ok) throw new Error(await res.text());
      data = await res.json();
      CRIT_CACHE.set(u, data);
      if (CRIT_CACHE.size > 12) CRIT_CACHE.delete(CRIT_CACHE.keys().next().value);
    }
    box.remove();
    const {text, settings, crop} = data;
    const keys = settings ? Object.keys(settings).filter(k => RANGES[k]) : [];
    const list = keys.map(k => `${k} ${(+settings[k]).toFixed(2)}`).join(" · ");
    const cropTxt = crop
      ? `Crop: keep ${Math.round(crop.w * 100)}% × ${Math.round(crop.h * 100)}% from ${Math.round(crop.x * 100)}%, ${Math.round(crop.y * 100)}%${crop.angle ? `, straighten ${crop.angle}°` : ""}`
      : "";
    const d = aiLog(`<div class="critique">${cached ? '<div class="src">Same settings as the last critique, not sent again.</div>' : ""}${mdLite(text)}${keys.length
      ? `<div class="adj">${esc(list)}</div><button class="primary" data-apply>Apply these settings</button>`
      : ""}${crop ? `<div class="adj">${esc(cropTxt)}</div><button class="primary" data-crop>Apply crop</button>` : ""}</div>`, "say");
    const btn = d.querySelector("[data-apply]");
    if (btn) btn.onclick = () => applyCritique(settings, btn);
    const cb = d.querySelector("[data-crop]");
    if (cb) cb.onclick = () => applyCrop(crop, cb);
  } catch (e) {
    box.remove();
    aiLog("Could not rate the photo: " + esc(e.message), "error");
  }
}
// applyCrop sets the photo's crop to the critic's rectangle, through the same
// per-photo geometry store the crop tool uses, and offers to undo it.
async function applyCrop(c, btn){
  const before = {...(GEO[S.photo.id] || {})};
  if (!await saveGeometry({turn: before.turn || 0, angle: c.angle || 0, x: c.x, y: c.y, w: c.w, h: c.h})) return;
  toast("Crop applied. Undo puts the frame back.", 5000);
  if (!btn) return;
  btn.textContent = "Undo crop";
  btn.onclick = async () => {
    await saveGeometry(before);
    btn.textContent = "Crop applied";
    btn.disabled = true;
  };
}
// saveGeometry stores a photo's geometry (all zero = no crop) and re-renders.
async function saveGeometry(g){
  const body = {id: S.photo.id, turn: g.turn || 0, angle: +(+g.angle || 0).toFixed(2),
                x: g.x || 0, y: g.y || 0, w: g.w || 0, h: g.h || 0};
  const res = await fetch("/api/geometry", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  if (!res.ok){ toast("Could not save the crop: " + esc(await res.text()), 7000); return false; }
  GEO[S.photo.id] = await res.json();
  $("#cropBtn").classList.toggle("on", !!geoKey(S.photo.id));
  if (ZOOM.on) setZoom(false);
  renderBig();
  return true;
}
// CRIT_CACHE remembers critiques by their request (photo, settings, note).
const CRIT_CACHE = new Map();
// RANGES is each slider's allowed range, for what the AI may set.
const RANGES = Object.fromEntries(SLIDERS.map(([k,, min, max]) => [k, [min, max]]));
// applyCritique puts the model's settings on the sliders, within their ranges,
// and offers to undo them: an AI edit is a guess, and a click should not cost
// the edit that was there before.
function applyCritique(settings, btn){
  const before = {...S.params};
  let n = 0;
  for (const [k, v] of Object.entries(settings)){
    const r = RANGES[k];
    if (!r || !isFinite(v)) continue;
    S.params[k] = Math.max(r[0], Math.min(r[1], v));
    n++;
  }
  if (!n){ toast("The critique suggested nothing this app can set.", 5000); return; }
  syncSliders(); scheduleRender();
  toast(`Applied ${n} setting${n > 1 ? "s" : ""} from the critique.`, 5000);
  if (!btn) return;
  btn.textContent = "Undo";
  btn.onclick = () => {
    S.params = {...before};
    syncSliders(); scheduleRender();
    btn.textContent = "Applied";
    btn.disabled = true;
    toast("Settings restored.", 4000);
  };
}
// mdLite renders the model's Markdown: headings and paragraphs, escaped.
function mdLite(s){
  return esc(s).split(/\n{2,}/).map(p =>
    p.replace(/^#{1,3}\s+(.+)$/gm, "<h4>$1</h4>").replace(/\n/g, "<br>")).join("");
}

// ---------- wiring ----------
function bind(){
  buildSliders();
  // Cull filters: the list, the cull, Export and Finish all read these.
  $("#ratingFilter").value = store.get("ratingFilter", "any");
  $("#statusFilter").value = store.get("statusFilter", "hide");
  $("#cullAdvance").checked = store.get("cullAdvance", true);
  $("#ratingFilter").onchange = e => { store.set("ratingFilter", e.target.value); e.target.blur(); applyCullFilters(); };
  $("#statusFilter").onchange = e => { store.set("statusFilter", e.target.value); e.target.blur(); applyCullFilters(); };
  $("#cullAdvance").onchange = e => { store.set("cullAdvance", e.target.checked); e.target.blur(); };
  $("#cullRating").innerHTML = [1,2,3,4,5].map(n => `<button data-n="${n}" title="${n} star${n>1?"s":""}">★</button>`).join("");
  document.querySelectorAll("#cullRating button").forEach(b => b.onclick = () => { b.blur(); cullRate(+b.dataset.n); });
  $("#cullToggle").onclick = () => { $("#cullToggle").blur(); CULL.on ? cullClose() : cullOpen(); };
  $("#cullExit").onclick = cullClose;
  $("#cullPrev").onclick = () => cullStep(-1);
  $("#cullNext").onclick = () => cullStep(1);
  $("#cullReject").onclick = () => { $("#cullReject").blur(); cullReject(); };
  $("#cullClear").onclick = () => { $("#cullClear").blur(); cullClear(); };
  $("#cullFinish").onclick = () => { $("#cullFinish").blur(); batchOpen("filtered", true); };
  $("#cullDevelop").onclick = () => { $("#cullDevelop").blur(); cullDevelop(); };
  $("#settingsBtn").onclick = () => $("#settingsDlg").classList.add("on");
  $("#settingsClose").onclick = () => $("#settingsDlg").classList.remove("on");
  $("#camSel").value = S.cam;
  $("#camSel").onchange = e => { S.cam = e.target.value; store.set("cam", S.cam); refreshList(); drawChips(); drawGrid(); };
  $("#srcSel").onchange = e => { S.src = e.target.value; store.set("src", S.src); refreshList(); drawChips(); drawGrid(); };
  let qt; $("#q").oninput = e => { clearTimeout(qt); qt = setTimeout(() => { S.q = e.target.value; refreshList(); drawChips(); drawGrid(); }, 200); };
  $("#tileSize").value = store.get("tile", 340);
  $("#tileSize").onchange = e => { store.set("tile", +e.target.value); drawGrid(); };
  $("#looksSel").value = S.looks;
  $("#looksSel").onchange = e => { S.looks = e.target.value; store.set("looks", S.looks); S.lookOpen = null; S.lookKey = ""; e.target.blur(); refreshList(); drawGrid(); };
  $("#comp").checked = store.get("comp", true);
  $("#comp").onchange = e => { store.set("comp", e.target.checked); $("#detail").classList.contains("on") ? renderBig() : drawGrid(); };
  $("#back").onclick = () => closeDetail(); // not the click event as keepView
  $("#prev").onclick = () => stepPreset(-1);
  $("#next").onclick = () => stepPreset(1);
  const orig = $("#orig");
  orig.onmousedown = () => renderBig(true);
  orig.onmouseup = orig.onmouseleave = () => renderBig();
  $("#reset").onclick = () => { S.params = {...S.base}; syncSliders(); renderBig(); };
  $("#undoBtn").onclick = () => { undoStep(); $("#undoBtn").blur(); };
  $("#redoBtn").onclick = () => { redoStep(); $("#redoBtn").blur(); };
  $("#copyLook").onclick = () => { copyLook(); $("#copyLook").blur(); };
  $("#pasteLook").onclick = () => { pasteLook(); $("#pasteLook").blur(); };
  $("#wbPick").onclick = () => { toggleWBPick(); $("#wbPick").blur(); };
  $("#bgBtn").onclick = () => { cycleBackdrop(); $("#bgBtn").blur(); };
  $("#snapAdd").onclick = addSnapshot;
  $("#snapName").onkeydown = e => { if (e.key === "Enter"){ e.preventDefault(); addSnapshot(); } };
  document.querySelectorAll(".scopeTab").forEach(b => {
    b.classList.toggle("on", b.dataset.scope === VIEW.scope);
    b.onclick = () => { setScope(b.dataset.scope); b.blur(); };
  });
  applyBackdrop();
  paintUndo();
  $("#save").onclick = savePreset;
  $("#lookExport").onclick = lookExport;
  $("#lookImport").onclick = () => $("#lookFile").click();
  $("#lookFile").onchange = e => { importLookFile(e.target.files[0]); e.target.value = ""; };
  $("#saveEdits").onclick = savePhotoEdits;
  $("#selAll").onclick = selectAllPhotos;
  $("#selFav").onclick = selectFavoritePhotos;
  $("#selClear").onclick = () => { if (S.photo){ S.sel = new Set([S.photo.id]); S.selAnchor = S.photo.id; paintSelection(); } };
  $("#photoSearch").oninput = applyCullFilters;
  $("#photoSort").onchange = () => { store.set("photoSort", $("#photoSort").value); renderPhotoList(); };
  $("#photoSort").value = store.get("photoSort", "folder");
  $("#rescanBtn").onclick = async () => {
    const b = $("#rescanBtn"); b.disabled = true;
    try {
      const r = await fetch("/api/rescan", {method: "POST"});
      if (!r.ok){ toast("Rescan failed: " + esc(await r.text()), 4000); return; }
      const d = await r.json();
      await Promise.all([loadPhotos(), loadEdits()]);
      toast(`Rescanned library: ${d.photoCount} photos.`, 2500);
    } finally { b.disabled = false; b.blur(); }
  };
  $("#tabLooks").onclick = () => { S.filmTab = false; drawGrid(); syncModeDeck(); };
  $("#tabFilm").onclick = () => { S.filmTab = true; drawGrid(); syncModeDeck(); };
  $("#modeLibrary").onclick = openLibraryView;
  $("#modeCompare").onclick = openCompareView;
  $("#libCompare").onclick = openCompareView;
  $("#libSize").oninput = e => { $("#libGrid")?.style.setProperty("--lib-sz", e.target.value + "px"); };
  $("#cmpSwap").onclick = () => { [CMP.a, CMP.b] = [CMP.b, CMP.a]; paintCompareView(); };
  $("#cmpStep").onclick = () => {
    const vis = visiblePhotos();
    if (!vis.length) return;
    const i = vis.findIndex(p => p.id === CMP.b?.id);
    CMP.b = vis[(i + 1) % vis.length];
    paintCompareView();
  };
  for (const k of ["A", "B"]){
    $("#cmpStar" + k).onclick = async () => { const ph = CMP[k.toLowerCase()]; if (ph){ await toggleFavorite(ph.id); paintCompareView(); } };
    $("#cmpRej" + k).onclick = async () => { const ph = CMP[k.toLowerCase()]; if (ph){ await fetch("/api/cull", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({id: ph.id, reject: !ph.reject})}); ph.reject = !ph.reject; paintCompareView(); } };
    $("#cmpDev" + k).onclick = () => { const ph = CMP[k.toLowerCase()]; if (ph){ hideExtraViews(); selectPhoto(ph.id); openDetail(S.idx >= 0 ? S.idx : -1); } };
  }
  $("#modeDevelop").onclick = () => {
    if (CULL.on) cullClose(true);
    hideExtraViews();
    if (!$("#detail").classList.contains("on")) openDetail(S.idx >= 0 ? S.idx : -1);
    syncModeDeck();
  };
  $("#modeLooks").onclick = () => {
    if (CULL.on) cullClose(true);
    hideExtraViews();
    S.filmTab = false;
    if ($("#detail").classList.contains("on")) closeDetail(); else { $("#gridView").style.display = ""; drawGrid(); }
    syncModeDeck();
  };
  $("#modeFilm").onclick = () => {
    if (CULL.on) cullClose(true);
    hideExtraViews();
    S.filmTab = true;
    if ($("#detail").classList.contains("on")) closeDetail(); else { $("#gridView").style.display = ""; drawGrid(); }
    syncModeDeck();
  };
  $("#modeCull").onclick = () => { hideExtraViews(); if (!CULL.on) cullOpen(); syncModeDeck(); };
  $("#panel").addEventListener("input", e => { if (e.target.type === "range") paintFader(e.target); });
  document.querySelectorAll("#signalFlow .sfBtn").forEach(b => b.onclick = () => { setStation(b.dataset.st); b.blur(); });
  $("#filmRackSearch").oninput = paintFilmRack;
  $("#soloExit").onclick = () => { if (document.body.classList.contains("full")) toggleFull(); };
  const setStrip = on => {
    document.body.classList.toggle("strip", !!on);
    $("#stripBtn")?.classList.toggle("on", !!on);
    store.set("strip", !!on);
    setTimeout(() => { if ($("#detail").classList.contains("on")){ layoutSplit(); fitOver($("#clipCv")); } }, 50);
  };
  $("#stripBtn").onclick = () => { setStrip(!document.body.classList.contains("strip")); $("#stripBtn").blur(); };
  setStrip(store.get("strip", false));
  setStation(store.get("station", "sensor"));
  $("#welcomePick").onclick = chooseFirstFolder;
  $("#welcomeCard").onclick = importFromCard;
  $("#export").onclick = () => exportImage("jpeg");
  $("#exportPng").onclick = () => exportImage("png");
  $("#exportTiff").onclick = () => exportImage("tiff");
  $("#xmpBtn").onclick = writeXMPSidecars;
  $("#exportDng").onclick = () => exportImage("rawdng");
  $("#exportDngR").onclick = () => exportImage("dng");
  $("#exportTop").onclick = exportOpen;
  $("#finishWeb").onclick = () => { finishClose(); publishOpen(); };
  $("#bWeb").onclick = () => { batchClose(); publishOpen(); };
  $("#pubGo").onclick = () => { if (PUB.done){ publishClose(); return; } publishStart(); };
  $("#pubClose").onclick = publishClose;
  publishCropInit();
  $("#finishClose").onclick = finishClose;
  $("#finishMore").onclick = () => { finishClose(); openExportGroup(); };
  $("#finishGo").onclick = finishSave;
  $("#finishDest").onchange = () => { $("#finishDestRow").style.display = $("#finishDest").value === "chosen" ? "flex" : "none"; };
  $("#finishDestPick").onclick = async () => {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog", 6000); return; }
    const {path} = await r.json();
    if (path){ $("#finishDestPath").value = path; store.set("exportFolder", path); $("#finishDest").value = "chosen"; $("#finishDestRow").style.display = "flex"; }
  };
  // Clicking the dark backdrop of a small dialog closes it, like Cancel.
  for (const [id, close] of [["#finishDlg", finishClose], ["#batch", batchClose], ["#publishDlg", publishClose], ["#cardDlg", cardClose], ["#settingsDlg", () => $("#settingsDlg").classList.remove("on")]])
    $(id).addEventListener("click", e => { if (e.target.id === id.slice(1)) close(); });
  cropInit();
  curveInit();
  wheelsInit();
  hslInit();
  try { const v = localStorage.getItem("fl.nr"); if (v !== null) $("#nr").value = v; } catch {}
  $("#nr").onchange = e => { try { localStorage.setItem("fl.nr", e.target.value); } catch {} };
  $("#sppOpen").onclick = () => openInSPP(false);
  $("#folders").onclick = editFolders;
  $("#updateCheck").onclick = checkNow;
  $("#quit").onclick = quitApp;
  $("#aiOpen").onclick = $("#aiOpen2").onclick = aiOpen;
  $("#aiClose").onclick = () => $("#aiPanel").classList.remove("on");
  $("#aiStart").onclick = startAgent;
  $("#aiRate").onclick = aiCritique;
  $("#aiSave").onclick = aiSave;
  $("#aiCancel").onclick = () => aiSetup(false);
  $("#aiKey").onkeydown = e => { if (e.key === "Enter") aiSave(); };
  $("#aiStop").onclick = () => { stopAgent(); aiLog("Stopped.", "status"); };
  $("#batchBtn").onclick = () => batchOpen();
  $("#lutBtn").onclick = () => {
    const p = current(), u = new URLSearchParams();
    if (p && !dirty()) u.set("preset", p.id); else u.set("p", JSON.stringify(S.params));
    const sz = $("#lutSize")?.value;
    if (sz && sz !== "33") u.set("size", sz);
    const a = document.createElement("a"); a.href = "/api/lut?" + u; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
  };
  $("#bStart").onclick = () => { if (BATCH.done){ batchClose(); return; } batchStart(); };
  $("#bStop").onclick = () => { if (BATCH.ctl) BATCH.ctl.abort(); };
  $("#bClose").onclick = batchClose;
  $("#batch").addEventListener("change", batchArm);
  $("#batch").addEventListener("input", batchArm);
  $("#bDest").onchange = () => {
    $("#bDestRow").style.display = $("#bDest").value === "chosen" ? "flex" : "none";
  };
  $("#bDestPick").onclick = async () => {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog", 6000); return; }
    const {path} = await r.json();
    if (path){ $("#bDestPath").value = path; store.set("exportFolder", path); $("#bDest").value = "chosen"; $("#bDestRow").style.display = "flex"; }
  };
  $("#bPhotos").onchange = () => {
    if (!BATCH.done) $("#bStart").textContent = $("#bPhotos").checked ? "Export to Photos" : "Export";
    batchArm();
  };
  document.querySelectorAll('input[name=bScope]').forEach(r => r.onchange = () => {
    const ids = batchIds(r.value);
    $("#bSelectedLab").textContent = `The selected photos (${batchIds("selected").length})`;
    const edits = ids.filter(hasSavedEdit);
    $("#bEditChoice").style.display = edits.length ? "" : "none";
  });
  $("#cardBtn").onclick = importFromCard;
  $("#cardStart").onclick = cardStart;
  $("#cardStop").onclick = () => { if (CARD.ctl) CARD.ctl.abort(); };
  $("#cardClose").onclick = cardClose;
  $("#cardRoot").onchange = cardScan;
  $("#cardICloud").onchange = () => {
    if ($("#cardICloud").checked && !$("#cardLibrary").value.trim()){
      $("#cardLibrary").value = CARD.settings?.icloudDir || "";
    }
  };
  $("#cardPick").onclick = async () => {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog", 6000); return; }
    const {path} = await r.json();
    if (!path) return;
    if (![...$("#cardRoot").options].some(o => o.value === path)) $("#cardRoot").insertAdjacentHTML("beforeend", `<option value="${esc(path)}">${esc(path)}</option>`);
    $("#cardRoot").value = path;
    await cardScan();
  };
  $("#cardLibPick").onclick = async () => {
    const r = await fetch("/api/pickfolder");
    if (!r.ok){ toast("Could not open the folder dialog", 6000); return; }
    const {path} = await r.json();
    if (path) $("#cardLibrary").value = path;
  };
  $("#splitBtn").onclick = () => { VIEW.split = !VIEW.split; setView(); $("#splitBtn").blur(); };
  $("#clipBtn").onclick = () => { VIEW.clip = !VIEW.clip; setView(); $("#clipBtn").blur(); };
  let splitDrag = false;
  const setSplitFromEvent = e => {
    const r = shown().getBoundingClientRect();
    if (!r.width) return;
    VIEW.splitX = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    layoutSplit();
  };
  $("#splitLine").addEventListener("mousedown", e => {
    if (!VIEW.split) return;
    e.preventDefault(); e.stopPropagation();
    splitDrag = true;
  });
  $("#stage").addEventListener("mousedown", e => {
    if (WB_PICK && e.button === 0){ e.preventDefault(); e.stopPropagation(); pickWBAt(e); return; }
    if (VIEW.split && !ZOOM.on && !CROP.on && e.button === 0 && !e.target.closest("#cropBar")){
      splitDrag = true;
      setSplitFromEvent(e);
    }
  });
  window.addEventListener("mousemove", e => {
    if (splitDrag){ setSplitFromEvent(e); return; }
  });
  window.addEventListener("mouseup", () => { splitDrag = false; });
  $("#stage").addEventListener("mousemove", e => { if (!splitDrag) updateCursorRGB(e); });
  $("#stage").addEventListener("mouseleave", () => { const el = $("#cursorRGB"); if (el) el.textContent = ""; });
  window.addEventListener("resize", () => { layoutSplit(); fitOver($("#clipCv")); });
  let origDown = false;
  document.addEventListener("keydown", e => {
    // Esc closes the small dialogs, whatever control inside them has focus.
    if (e.key === "Escape"){
      for (const [id, close] of [["#finishDlg", finishClose], ["#batch", batchClose], ["#publishDlg", publishClose], ["#cardDlg", cardClose], ["#aiPanel", () => $("#aiPanel").classList.remove("on")], ["#whatsNew", () => $("#whatsNew").classList.remove("on")]])
        if ($(id)?.classList.contains("on")){ e.preventDefault(); close(); return; }
    }
    if ($("#foldersDlg").classList.contains("on") && e.key === "Escape"){ e.preventDefault(); $("#foldersDlg").classList.remove("on"); return; }
    if ($("#settingsDlg").classList.contains("on") && e.key === "Escape"){ e.preventDefault(); $("#settingsDlg").classList.remove("on"); return; }
    // In the cull, the keys own the window; a filter select may keep the
    // focus, and 1–5 must still rate rather than change the select.
    if (CULL.on){
      if (e.target.matches("input[type=text],input[type=password],input[type=search],textarea")) return;
      if (e.key === "Escape"){ e.preventDefault(); cullClose(); return; }
      if (e.repeat) return;
      if (/^[1-5]$/.test(e.key)){ e.preventDefault(); cullRate(+e.key); return; }
      if (e.key === "x" || e.key === "X"){ e.preventDefault(); cullReject(); return; }
      if (e.key === "u" || e.key === "U"){ e.preventDefault(); cullClear(); return; }
      if (e.key === "d" || e.key === "D"){ e.preventDefault(); cullDevelop(); return; }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp"){ e.preventDefault(); cullStep(-1); return; }
      if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown"){ e.preventDefault(); cullStep(1); return; }
      if (e.key === "Tab"){ e.preventDefault(); const v = sides(); const show = !(v.list || v.panel); setSides(show, show); return; }
      if (e.key === "f" || e.key === "F"){ e.preventDefault(); toggleFavorite(S.photo?.id).then(p => p && paintCullRating(p)); return; }
      return; // nothing else should crop, zoom or leave the cull by accident
    }
    if (e.target.matches("input[type=text],input[type=password],input[type=search],select,textarea,input[type=range]")) return;
    // Undo / redo of the editor's own state (not the browser's).
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "z" || e.key === "Z")){
      e.preventDefault();
      if (e.shiftKey) redoStep(); else undoStep();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.key === "c" || e.key === "C")){
      e.preventDefault(); copyLook(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.key === "v" || e.key === "V")){
      e.preventDefault(); pasteLook(); return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "y" || e.key === "Y")){
      e.preventDefault(); redoStep(); return;
    }
    const inDetail = $("#detail").classList.contains("on");
    if ($("#filmCmp").classList.contains("on")){ if (e.key === "Escape"){ e.preventDefault(); filmCompareClose(); } return; }
    // In the crop editor: Enter saves, Esc cancels, arrows do nothing else.
    if (CROP.on){
      if (e.key === "Escape"){ e.preventDefault(); cropClose(); }
      else if (e.key === "Enter"){ e.preventDefault(); cropSave(); }
      return;
    }
    // ↑/↓ = previous/next photo, ←/→ = previous/next preset (in the grid
    // ←/→ opens the editor on the first/last preset).
    if ((e.key === "F" || e.key === "f") && e.shiftKey && !e.ctrlKey && !e.metaKey){ e.preventDefault(); toggleFull(); return; }
    if ((e.key === "l" || e.key === "L") && !e.ctrlKey && !e.metaKey && !e.altKey && inDetail){ e.preventDefault(); toggleFull(); return; }
    if (e.key === "F11"){ e.preventDefault(); toggleFull(); return; }
    if (inDetail && /^[1-5]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey){
      e.preventDefault();
      setStation(["sensor","glass","film","darkroom","output"][+e.key - 1]);
      return;
    }
    if (e.key === "Escape" && document.body.classList.contains("full")){ e.preventDefault(); toggleFull(); return; }
    if ((e.key === "k" || e.key === "K") && !e.ctrlKey && !e.metaKey && !e.altKey && S.photo){ e.preventDefault(); cullOpen(); return; }
    if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && !$("#detail").classList.contains("on") && !e.shiftKey){ e.preventDefault(); $("#settingsDlg").classList.add("on"); return; }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey){ e.preventDefault(); const v = sides(); const show = !(v.list || v.panel); setSides(show, show); return; }
    if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && S.photo){ e.preventDefault(); toggleFavorite(S.photo.id); return; }
    if (e.key === "Delete" && !e.ctrlKey && !e.metaKey && S.photo){ e.preventDefault(); deletePhoto(S.photo.id); return; }
    if ((e.key === "z" || e.key === "Z") && !e.ctrlKey && !e.metaKey && $("#detail").classList.contains("on")){ e.preventDefault(); setZoom(!ZOOM.on); return; }
    if (inDetail && (e.key === "+" || e.key === "=") && !e.ctrlKey && !e.metaKey){ e.preventDefault(); if (!ZOOM.on) setZoom(true, .5, .5); else { ZOOM.scale = Math.min(8, ZOOM.scale * 1.5); zoomBadge(); scheduleZoomRender(); } return; }
    if (inDetail && (e.key === "-" || e.key === "_") && !e.ctrlKey && !e.metaKey && ZOOM.on){ e.preventDefault(); const ns = ZOOM.scale / 1.5; if (ns < 1.05) setZoom(false); else { ZOOM.scale = ns; zoomBadge(); scheduleZoomRender(); } return; }
    if (inDetail && e.key === "0" && !e.ctrlKey && !e.metaKey && ZOOM.on){ e.preventDefault(); setZoom(false); return; }
    if ((e.key === "[" || e.key === "]") && S.photo){ e.preventDefault(); setRot(rotOf(S.photo.id) + (e.key === "[" ? 90 : -90)); return; }
    if (e.key === "ArrowDown" || e.key === "PageDown"){ e.preventDefault(); stepPhoto(1); }
    else if (e.key === "ArrowUp" || e.key === "PageUp"){ e.preventDefault(); stepPhoto(-1); }
    else if (e.key === "ArrowRight"){ e.preventDefault(); stepPreset(1); }
    else if (e.key === "ArrowLeft"){ e.preventDefault(); stepPreset(-1); }
    else if (!inDetail) return;
    else if (e.key === "Escape") closeDetail();
    else if ((e.key === "o" || e.key === "O") && !origDown){ origDown = true; renderBig(true); }
    else if (e.key === "\\" && !e.ctrlKey && !e.metaKey){ VIEW.origToggle = !VIEW.origToggle; $("#orig").classList.toggle("on", VIEW.origToggle); renderBig(VIEW.origToggle); }
    else if ((e.key === "s" || e.key === "S") && inDetail && !e.ctrlKey && !e.metaKey){ VIEW.split = !VIEW.split; setView(); }
    else if ((e.key === "c" || e.key === "C") && inDetail && !e.ctrlKey && !e.metaKey){ VIEW.clip = !VIEW.clip; setView(); }
    else if ((e.key === "r" || e.key === "R") && inDetail && !e.ctrlKey && !e.metaKey){ e.preventDefault(); cropOpen(); }
  });
  document.addEventListener("keyup", e => { if ((e.key === "o" || e.key === "O") && origDown){ origDown = false; renderBig(); } });
  window.addEventListener("blur", () => { if (origDown){ origDown = false; renderBig(); } });
  // Leaving the page while in the cull must not leave the server in cull mode:
  // the next page load would otherwise show JPEGs only and never develop raw.
  window.addEventListener("pagehide", () => {
    if (CULL.on) navigator.sendBeacon("/api/cullmode", new Blob(['{"on":false}'], {type: "application/json"}));
  });
  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if ($("#detail").classList.contains("on")) renderBig(); if (CULL.on && $("#cullImg").classList.contains("on")) cullFit($("#cullImg"), +$("#cullImg").dataset.rot || 0); }, 300); });
}

(async function init(){
  bind();
  zoomInit();
  await Promise.all([loadPhotos(), loadPresets(false), aiInit(), sppInit(), capsInit(), allImagesInit(), accInit(), cardDetect(), demoInit()]);
  loadEdits();
  $("#favOnly").checked = !!store.get("favOnly", false);
  $("#favOnly").onchange = e => { store.set("favOnly", e.target.checked); applyFavFilter(); };
  applyFavFilter();
  sidesInit();
  filmsInit().then(() => { if (S.filmTab) drawGrid(); paintFilmRack(); }); papersInit(); filtersInit();
  updateInit();
  setInterval(updateInit, 6 * 3600 * 1000);
  // Deep link: ?photo=<id or file name>&groups=SLIDE,BW&q=velvia&tile=400
  const qp = new URLSearchParams(location.search);
  if (qp.has("groups")) S.groups = new Set(qp.get("groups").split(",").filter(Boolean).map(g => g.toUpperCase()));
  if (qp.has("q")) { S.q = qp.get("q"); $("#q").value = S.q; }
  if (qp.has("tile")) $("#tileSize").value = qp.get("tile");
  const want = qp.get("photo");
  const linked = want && S.photos.find(p => p.id === want || p.name.toLowerCase() === want.toLowerCase());
  drawChips();
  refreshList();
  // Open in the editor unless the user last worked in the grid, or the link
  // asks for the grid (it filters the looks).
  const first = S.photos.find(p => p.id === (linked ? linked.id : store.get("photo", S.photos[0]?.id))) || S.photos[0];
  const gridLink = qp.has("groups") || qp.has("q") || qp.has("tile");
  if (first && !first.unsupported && !gridLink && store.get("view", "edit") === "edit") openDetail(-1, true);
  selectPhoto(first?.id);
})();
