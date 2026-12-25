/* NAYO, the Nayash Group app: live sync.
   Gives the app the same claude.use("db" | "user") interface it has inside Claude, backed by Supabase
   (table public.nis_docs, one shared company book). Every change is kept on the device first, so the
   app works with no internet; queued changes go up as soon as it is back online. */
(function () {
  const CFG = window.NIS_CFG || {};
  const K = { cache: "nis-cache-v1", pend: "nis-pending-v1", who: "nis-who-v1", role: "nis-role-v1" };
  // The app moved to billing.nayash.in. The old github.io address forwards there (links, client links and site passes included),
  // but only once nothing saved on this device is still waiting to sync, so no entry is left behind.
  const FWD = /\.github\.io$/.test(location.hostname) ? "https://billing.nayash.in/" : "";
  const fwdNow = () => { let n = 0; try { n = Object.keys(JSON.parse(localStorage.getItem(K.pend) || "{}")).length; } catch {} if (FWD && !n) { location.replace(FWD + location.search + location.hash); return true; } return false; };
  if (fwdNow()) { window.claude = { use: () => new Promise(() => {}) }; return; }
  const rd = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const wr = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  let sb = null;
  try { sb = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "nis-auth" } }); } catch (e) { console.error(e); }

  let cache = rd(K.cache, {}), pending = rd(K.pend, {}), WHO = rd(K.who, null), ROLE = rd(K.role, null), loaded = false;
  const ADM = () => !ROLE || ROLE.role === "admin"; // partners read and write directly; everyone else goes through the checked functions
  const saveCache = () => wr(K.cache, cache), savePend = () => wr(K.pend, pending);

  /* ---------- status pill ---------- */
  let state = "local";
  function status(s) {
    state = s; const el = document.getElementById("nisSync"); if (!el) return;
    const n = Object.keys(pending).length;
    const t = { live: "Synced", syncing: "Syncing…", offline: n ? `Offline · ${n} to sync` : "Offline", local: "Connecting…" }[s] || s;
    el.dataset.s = s; el.querySelector("span").textContent = t;
  }

  /* ---------- Firestore-like interface over the cache ---------- */
  const subs = new Set();
  const segs = (p) => p.split("/");
  const inColl = (p, c) => p.startsWith(c + "/") && segs(p).length === segs(c).length + 1;
  const mk = (p) => ({ id: segs(p).pop(), exists: cache[p] !== undefined, data: () => cache[p], metadata: { fromCache: !loaded } });
  const collSnap = (c) => { const docs = Object.keys(cache).filter((p) => inColl(p, c)).sort().map(mk); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: !loaded } }; };
  const emit = (path) => { for (const s of subs) try { if (s.kind === "doc" ? s.key === path : inColl(path, s.key)) s.cb(s.kind === "doc" ? mk(path) : collSnap(s.key)); } catch (e) { console.error(e); } };
  const emitAll = () => { for (const s of subs) try { s.cb(s.kind === "doc" ? mk(s.key) : collSnap(s.key)); } catch (e) { console.error(e); } };

  // two devices gave out the same number while offline: the one that syncs second takes the next free number
  async function renumber(path, data) {
    const po = !data.doc, d = data.doc || data, from = String(d.no || ""), m = /^(.*?)(\d+)$/.exec(from); await pull();
    let max = 0; for (const [p, v] of Object.entries(cache)) { const o = v && (v.doc || v); if (p === path || !o || !o.no || !!v.doc !== !po || (!po && o.type !== d.type) || (po && !/\/lists\/pos\//.test(p))) continue; const x = String(o.no); if (m && x.startsWith(m[1]) && /^\d+$/.test(x.slice(m[1].length))) max = Math.max(max, +x.slice(m[1].length)); }
    const to = m ? m[1] + String(Math.max(max, +m[2]) + 1).padStart(m[2].length, "0") : from + "/2", nd = JSON.parse(JSON.stringify(data)); (nd.doc || nd).no = to;
    cache[path] = nd; pending[path] = nd; saveCache(); savePend(); emit(path); return { id: path.split("/").pop(), from, to, po }; }
  let flushing = null, refused = false;
  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      if (!sb || !WHO || navigator.onLine === false) { status("offline"); return; }
      const tried = new Map(), moved = new Map(); let turns = 0;
      for (;;) { // keep going until the queue is empty: changes made while a sync runs go up in the same run
        const path = Object.keys(pending).find((k) => tried.get(k) !== pending[k]); if (path === undefined) break;
        const data = pending[path]; tried.set(path, data);
        const { error } = ADM() ? (data === null
          ? await sb.from("nis_docs").delete().eq("path", path)
          : await sb.from("nis_docs").upsert({ path, data, updated_at: new Date().toISOString() }))
          : data === null ? await sb.rpc("nis_del", { p: path }) : await sb.rpc("nis_put", { p: path, d: data });
        if (error) {
          if (error.code === "23505" && /_uq/.test(error.message || "") && pending[path] === data && turns++ < 40) { const r = await renumber(path, data), was = moved.get(path); moved.set(path, was ? { ...r, from: was.from } : r); continue; }
          if (error.code === "P0001") { // the server refused it (role, closed year, a bill that went out): drop it, put the server's copy back, tell the person
            delete pending[path]; savePend(); refused = true; dispatchEvent(new CustomEvent("nis-denied", { detail: error.message })); continue; }
          if (/not on the team/i.test(error.message || "")) return lockOut();
          console.warn(error); if (/^(22|23|42)/.test(error.code || "")) continue; // this one record is stuck: the others still go up
          status("offline"); return; }
        if (pending[path] === data) { delete pending[path]; savePend(); }
        if (moved.has(path)) { dispatchEvent(new CustomEvent("nis-renumbered", { detail: moved.get(path) })); moved.delete(path); }
      }
      status(Object.keys(pending).length ? "offline" : "live"); fwdNow(); if (refused) { refused = false; pull().catch(() => {}); }
    })().finally(() => { flushing = null; });
    return flushing;
  }
  function put(path, data) {
    if (data === null) delete cache[path]; else cache[path] = data;
    saveCache(); emit(path);
    pending[path] = data;
    if (!savePend()) { try { localStorage.removeItem(K.cache); } catch {} // unsent work matters more than the offline copy, which comes back by itself
      if (!savePend()) dispatchEvent(new CustomEvent("nis-denied", { detail: "This phone's storage is full. Keep the app open and online until it says Synced." })); }
    status(navigator.onLine === false ? "offline" : "syncing");
    flush();
    return Promise.resolve(); // kept on the device either way; the queue syncs it
  }
  const docRef = (path) => ({
    id: segs(path).pop(), path,
    get: async () => mk(path),
    set: (d) => put(path, JSON.parse(JSON.stringify(d))),
    update: (d) => put(path, Object.assign({}, cache[path] || {}, JSON.parse(JSON.stringify(d)))),
    delete: () => put(path, null),
    onSnapshot(cb) { const s = { kind: "doc", key: path, cb }; subs.add(s); setTimeout(() => subs.has(s) && cb(mk(path)), 0); return () => subs.delete(s); },
    collection: (c) => collRef(path + "/" + c),
  });
  const collRef = (c) => ({
    path: c,
    doc: (id) => docRef(c + "/" + (id || Date.now().toString(36) + Math.random().toString(36).slice(2, 8))),
    add: async (d) => { const r = docRef(c + "/" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)); await r.set(d); return r; },
    get: async () => collSnap(c),
    onSnapshot(cb) { const s = { kind: "coll", key: c, cb }; subs.add(s); setTimeout(() => subs.has(s) && cb(collSnap(c)), 0); return () => subs.delete(s); },
    where() { return this; }, orderBy() { return this; }, limit() { return this; },
  });
  const DB = { doc: docRef, collection: collRef };

  async function pull() {
    const rows = []; let from = 0;
    if (!ADM()) { const { data, error } = await sb.rpc("nis_book"); if (error) { if (/not on the team/i.test(error.message || "")) return lockOut(); throw error; } rows.push(...(data || [])); }
    else for (;;) { const { data, error } = await sb.from("nis_docs").select("path,data").range(from, from + 999); if (error) throw error; rows.push(...data); if (data.length < 1000) break; from += 1000; }
    const n = {}; rows.forEach((r) => (n[r.path] = r.data));
    for (const [p, d] of Object.entries(pending)) { if (d === null) delete n[p]; else n[p] = d; } // unsent changes from this device win
    cache = n; loaded = true; saveCache(); emitAll();
  }
  let live = null;
  function listen() {
    if (live || !sb || !ADM()) return;
    live = sb.channel("nis-live").on("postgres_changes", { event: "*", schema: "public", table: "nis_docs" }, (p) => {
      const path = (p.new && p.new.path) || (p.old && p.old.path); if (!path || path in pending) return;
      if (p.eventType === "DELETE") { if (!(path in cache)) return; delete cache[path]; } else cache[path] = p.new.data;
      saveCache(); emit(path);
    }).subscribe((s) => { if (s === "SUBSCRIBED") status(Object.keys(pending).length ? "syncing" : "live"); if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") { live = null; status("offline"); } });
  }
  async function sync() {
    if (!sb || !WHO) return;
    if (navigator.onLine === false) { status("offline"); return; }
    try { status("syncing"); await flush(); await pull(); listen(); status(Object.keys(pending).length ? "offline" : "live"); }
    catch (e) { console.warn(e); status("offline"); }
  }
  addEventListener("online", sync);
  setInterval(() => { if (!document.hidden && WHO && !ADM()) { sync(); roleCheck(); } }, 45000); // no live feed for team logins: check every 45 s while open
  async function whoAmI(email) { // my team row, plus the switches my role has (Settings → Roles)
    let me = null; try { const { data } = await sb.from("nis_members").select("email,name,role,projects,until,approve_upto").eq("email", (email || "").toLowerCase()).maybeSingle(); me = data; } catch {}
    if (me && me.role !== "admin") { try { const { data } = await sb.from("nis_roles").select("perms").eq("role", me.role).maybeSingle(); if (data && Array.isArray(data.perms)) me.perms = data.perms; } catch {} }
    return me; }
  async function roleCheck() { // a partner changed my role or its switches: reload so the screens and data match
    if (!WHO || ADM()) return; const me = await whoAmI(WHO.email); if (!me) return;
    const a = JSON.stringify({ r: me.role, p: me.perms || null, j: me.projects || null, l: me.approve_upto }), b = JSON.stringify({ r: ROLE?.role, p: ROLE?.perms || null, j: ROLE?.projects || null, l: ROLE?.approve_upto });
    if (a !== b) { ROLE = me; wr(K.role, ROLE); cache = {}; saveCache(); location.reload(); } }
  function wipe() { [K.cache, K.pend, K.who, K.role].forEach((k) => { try { localStorage.removeItem(k); } catch {} });
    try { Object.keys(localStorage).filter((k) => /^ng\./.test(k)).forEach((k) => localStorage.removeItem(k)); } catch {}
    cache = {}; pending = {}; WHO = null; ROLE = null; }
  async function lockOut() { // taken off the team: nothing of the books stays on this device
    try { await sb.auth.signOut(); } catch {}
    wipe(); location.reload(); }
  addEventListener("offline", () => status("offline"));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

  /* ---------- site pass: site staff log expenses, no sign-in, can't read the books ---------- */
  const STOK = new URLSearchParams(location.search).get("s");
  if (STOK) {
    const call = async (fn, args) => { if (!sb || navigator.onLine === false) throw new Error("offline"); const { data, error } = await sb.rpc(fn, { t: STOK, ...args }); if (error) throw error; return data; };
    window.NIS_SITE = { token: STOK, book: () => call("nis_site_book", {}), add: (a) => call("nis_site_add", a) };
    window.NIS_SYNC = true;
    const EMPTY = { doc: (p) => ({ id: segs(p).pop(), get: async () => ({ exists: false, data: () => undefined }), set: async () => {}, delete: async () => {}, onSnapshot: () => () => {} }), collection: (c) => ({ doc: (id) => EMPTY.doc(c + "/" + id), get: async () => ({ docs: [], size: 0, empty: true }), onSnapshot: () => () => {}, add: async () => {} }) };
    window.claude = { use: async (n) => (n === "db" ? EMPTY : n === "user" ? { id: async () => "nayash" } : null) };
    return;
  }

  /* ---------- client view: a private link, read-only, no sign-in ---------- */
  const TOKEN = new URLSearchParams(location.search).get("c");
  const CLI = !TOKEN && !new URLSearchParams(location.search).get("s") ? rd("nis-client", null) : null; // a client signed in with their own login
  if (TOKEN || CLI?.cid) {
    const CK = TOKEN ? "nis-client-" + TOKEN.slice(0, 12) : "nis-client-app-" + CLI.cid;
    cache = rd(CK, {}); loaded = false;
    const RO = { ...DB };
    const ro = () => Promise.reject({ code: "readonly" });
    const wrapDoc = (r) => ({ ...r, set: ro, update: ro, delete: ro });
    RO.doc = (p) => wrapDoc(docRef(p));
    RO.collection = (c) => { const r = collRef(c); return { ...r, doc: (id) => wrapDoc(r.doc(id)), add: ro }; };
    const PK = "nis-pin-" + (TOKEN || "app").slice(0, 12);
    const pinGet = () => rd(PK, "") || "";
    const pinGate = (msg, locked) => { // the passbook stays shut until the client's PIN is entered; this phone then remembers it
      let g = document.getElementById("nisPin");
      if (!g) { g = document.createElement("div"); g.id = "nisPin"; document.body.appendChild(g); }
      g.innerHTML = `<form class="np-card" autocomplete="off"><div class="np-band"><span class="lg w np-logo" role="img" aria-label="Nayash Group"></span><img class="np-nayo" src="${window.IMG?.present || window.IMG?.wave || ""}" alt=""><div class="np-lock" aria-hidden="true"></div></div><div class="np-k">Billing passbook</div><h1>Enter your PIN</h1><p>For your privacy, this passbook opens with the 4-digit PIN Nayash Group sent you. This phone will remember it.</p>
        <input id="npPin" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" aria-label="PIN" ${locked ? "disabled" : ""}><div class="np-m" role="status">${msg || ""}</div><button type="submit" ${locked ? "disabled" : ""}>Open passbook</button></form>`;
      const f = g.querySelector("form"), inp = g.querySelector("#npPin"), m = g.querySelector(".np-m");
      if (!locked) setTimeout(() => inp.focus(), 50);
      f.onsubmit = async (e) => { e.preventDefault(); const p = inp.value.replace(/\D/g, ""); if (p.length < 4) { m.textContent = "Enter the 4-digit PIN."; return; }
        f.querySelector("button").disabled = true; m.textContent = "Checking…";
        try { const rows = await fetchBook(p); if (rows && rows.length) { wr(PK, p); g.remove(); apply(rows); return; }
          const st = await gateNow(); if (st === "locked") return pinGate("Too many wrong tries. Please wait 15 minutes, or ask Nayash Group for help.", true);
          pinGate("That PIN didn't match. Please check the message from Nayash Group."); } catch { m.textContent = "No connection. Try again."; f.querySelector("button").disabled = false; } };
    };
    const gateNow = async () => { if (!TOKEN) return "open"; const { data, error } = await sb.rpc("nis_client_gate", { t: TOKEN }); if (error) throw error; return data; };
    const fetchBook = async (p) => {
      if (!TOKEN) { const { data, error } = await sb.rpc("nis_cl_book", { c: CLI.cid }); if (error) { if (/not yours|JWT|auth/i.test(error.message || "")) { leave(); return []; } throw error; } return data || []; }
      const { data, error } = await sb.rpc("nis_client_book", p ? { t: TOKEN, p } : { t: TOKEN }); if (error) throw error; return data || []; };
    const leave = async () => { try { await sb.auth.signOut(); } catch {} Object.keys(localStorage).filter((k) => /^nis-client/.test(k)).forEach((k) => localStorage.removeItem(k)); location.replace(location.pathname); };
    function apply(data) {
        const n = {}; (data || []).forEach((r) => (n[r.path] = r.data));
        cache = n; loaded = true; wr(CK, n); emitAll(); status("live");
        window.NIS_CLIENT.ok = !!Object.keys(n).length; window.NIS_CLIENT.cid = (Object.keys(n).find((k) => k.includes("/lists/contracts/")) || "").split("/").pop(); window.NIS_CLIENT.onload?.();
        if (TOKEN) sb.rpc("nis_client_seen", { t: TOKEN }).then(() => {}, () => {});
    }
    async function load() {
      if (!sb || navigator.onLine === false) { status("offline"); return; }
      if (!TOKEN) { const { data } = await sb.auth.getSession(); if (!data?.session) return leave(); const u = data.session.user;
        try { const { data: cm } = await sb.rpc("nis_cl_me"); if (!cm || !cm.projects?.length) return leave(); APP.name = cm.name; APP.email = cm.email; APP.projects = cm.projects; wr("nis-client-me", cm);
          if (!cm.projects.some((x) => x.id === CLI.cid)) { wr("nis-client", { cid: cm.projects[0].id }); location.reload(); return; } } catch {}
        APP.temp = !!u.user_metadata?.nis_temp; }
      try {
        const st = await gateNow();
        if (st === "locked") { wr(CK, {}); cache = {}; emitAll(); return pinGate("Too many wrong tries. Please wait 15 minutes, or ask Nayash Group for help.", true); }
        if (st === "pin") { const p = pinGet(); if (!p) { wr(CK, {}); cache = {}; emitAll(); return pinGate(); }
          const rows = await fetchBook(p); if (!rows.length) { wr(PK, ""); wr(CK, {}); cache = {}; emitAll(); return pinGate("The PIN for this passbook has changed. Please enter the new one."); }
          document.getElementById("nisPin")?.remove(); return apply(rows); }
        document.getElementById("nisPin")?.remove();
        apply(await fetchBook());
      } catch (e) { console.warn(e); status("offline"); }
    }
    const me0 = rd("nis-client-me", {}) || {};
    const APP = TOKEN ? null : { cid: CLI.cid, name: me0.name || "", email: me0.email || "", projects: me0.projects || [], temp: false,
      go: (cid) => { wr("nis-client", { cid }); location.reload(); }, signOut: () => leave(), reload: () => load(),
      sign: async (s2, decision, sig, note) => { const { error } = await sb.rpc("nis_cl_sign", { c: CLI.cid, s: s2, decision, sig: sig || "", note: note || "" }); if (error) throw new Error(error.message); await load(); },
      photo: async (pid) => { const { data, error } = await sb.rpc("nis_cl_photo", { c: CLI.cid, pid }); if (error) throw error; return data; },
      setPassword: async (pw) => { const { error } = await sb.auth.updateUser({ password: pw, data: { nis_temp: false } }); if (error) throw error; APP.temp = false; } };
    window.NIS_CLIENT = { token: TOKEN || "app-" + CLI.cid, app: APP, ok: null, pinNow: () => pinGet(), tell: async (a) => { if (!sb || navigator.onLine === false) throw new Error("offline");
      const { data, error } = TOKEN ? await sb.rpc("nis_client_paid", { t: TOKEN, ...a, ...(pinGet() ? { pin: pinGet() } : {}) }) : await sb.rpc("nis_cl_paid", { c: CLI.cid, ...a }); if (error) throw error; return data; } };
    if (APP) { const memo = {}; window.NIS_PHOTO = async (id) => (memo[id] ||= await APP.photo(id)); }
    window.NIS_SYNC = true;
    window.claude = { use: async (n) => (n === "db" ? RO : n === "user" ? { id: async () => "nayash" } : null) };
    addEventListener("online", load);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
    (document.readyState === "loading" ? new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true })) : Promise.resolve()).then(load);
    return;
  }

  /* ---------- sign-in ---------- */
  const USER = { id: async () => (WHO ? "nayash" : null), me: async () => WHO, can: async () => !!WHO, canEdit: async () => !!WHO };
  let ok; const ready = new Promise((r) => (ok = (v) => { window.NIS_OPEN = true; r(v); }));
  async function finish(user) {
    try {
      const { data, error } = await sb.rpc("nis_allowed");
      if (!error && data !== true) {
        try { const { data: cm } = await sb.rpc("nis_cl_me"); if (cm && cm.projects?.length) { if (WHO) wipe(); wr("nis-client", { cid: cm.projects[0].id }); location.reload(); return; } } catch {}
        await sb.auth.signOut(); if (WHO) wipe(); gate(`${user.email} isn't on the Nayash invoice team yet.`); return; }
    } catch {}
    let me = await whoAmI(user.email);
    if (me && me.until && me.until < new Date().toISOString().slice(0, 10)) { await sb.auth.signOut(); wipe(); gate("Your access to the Nayash books has ended. Ask a partner if you still need it."); return; }
    const was = ROLE?.role; if (me) { ROLE = me; wr(K.role, ROLE); }
    const swap = (WHO && WHO.id !== user.id) || (was && me && was !== me.role) || (me && me.role !== "admin" && !was);
    WHO = { id: user.id, email: user.email || "", temp: !!user.user_metadata?.nis_temp }; wr(K.who, WHO);
    if (swap) { // another person or a new role on this device: start clean so nothing from the last login shows, even for a moment
      cache = {}; pending = {}; saveCache(); savePend();
      if (!sessionStorage.getItem("nis-swap")) { sessionStorage.setItem("nis-swap", "1"); Object.keys(localStorage).filter((k) => /^ng\./.test(k) && k !== "ng.proj").forEach((k) => localStorage.removeItem(k)); location.reload(); return; } }
    sessionStorage.removeItem("nis-swap");
    if (!ADM()) { // only what this role may use
      if (ROLE.role !== "accounts") { delete window.NIS_AI; delete window.NIS_PUSH; }
      delete window.NIS_BACKUP; delete window.NIS_ENQ; delete window.NIS_LINKS; delete window.NIS_SITES; }
    document.getElementById("nisGate")?.remove(); ok(true); sync();
    setTimeout(() => dispatchEvent(new CustomEvent("nis-signed-in")), 0); // the app asks a first-time person to choose their password
  }
  function gate(msg) {
    let g = document.getElementById("nisGate");
    if (!g) {
      g = document.createElement("div"); g.id = "nisGate";
      g.innerHTML = `<div class="ng-card">
        <div class="ng-band"><span class="lg w ng-logo" role="img" aria-label="Nayash Group"></span><img class="ng-nayo" src="${(window.IMG && (IMG.welcome || IMG.wave)) || ""}" alt=""></div>
        <form class="ng-form" autocomplete="on">
          <div class="ng-kick">NAYO</div>
          <h1>All of Nayash,<br>in one place.</h1>
          <p class="ng-sub">Sign in once. What you save shows up on your phone and computer within seconds, and it keeps working with no signal.</p>
          <label>Email<input id="ngEmail" type="email" autocomplete="username" required></label>
          <label>Password<input id="ngPw" type="password" autocomplete="current-password" required></label>
          <button id="ngGo" type="submit">Sign in</button>
          <div class="ng-err" id="ngErr" role="alert"></div>
          <div class="ng-foot">For Nayash clients and team. Your login comes from Nayash Group; forgot your password? Ask us to reset it.</div>
        </form></div>`;
      document.body.appendChild(g);
      g.querySelector("form").onsubmit = async (e) => {
        e.preventDefault();
        const email = g.querySelector("#ngEmail").value.trim(), pw = g.querySelector("#ngPw").value, b = g.querySelector("#ngGo"), er = g.querySelector("#ngErr");
        b.disabled = true; er.textContent = "";
        try { const { data, error } = await sb.auth.signInWithPassword({ email, password: pw }); if (error) throw error; await finish(data.user); }
        catch (err) { er.textContent = navigator.onLine === false ? "You're offline. Connect once to sign in; after that it works offline." : /invalid/i.test(err?.message || "") ? "That email and password don't match." : err?.message || "Couldn't sign in."; }
        finally { b.disabled = false; }
      };
    }
    g.querySelector("#ngErr").textContent = msg || "";
  }
  (async function boot() {
    if (document.readyState === "loading") await new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }));
    const pill = document.createElement("div"); pill.id = "nisSync"; pill.innerHTML = "<i></i><span></span>";
    pill.title = "Sync status"; pill.onclick = () => sync();
    (document.querySelector(".brand") || document.body).appendChild(pill); status(state);
    if (!sb) { gate("Couldn't load the sync service. Check your connection and reload."); return; }
    try { const { data } = await sb.auth.getSession(); if (data?.session?.user) { if (navigator.onLine === false) { WHO = WHO || { id: data.session.user.id, email: data.session.user.email }; document.getElementById("nisGate")?.remove(); ok(true); status("offline"); return; } await finish(data.session.user); return; } } catch {}
    if (WHO && navigator.onLine === false) { ok(true); status("offline"); return; }
    gate();
  })();

  window.NIS_SYNC = true;
  window.NIS_WHO = () => WHO;
  window.NIS_SIGN_OUT = async () => { try { await sb.auth.signOut(); } catch {} wipe(); location.reload(); };
  window.NIS_PENDING = () => Object.keys(pending).length;
  window.NIS_ROLE = () => ROLE || { role: "admin" };
  window.NIS_PASSWORD = async (pw) => { const { error } = await sb.auth.updateUser({ password: pw, data: { nis_temp: false } }); if (error) throw error; if (WHO) { WHO.temp = false; wr(K.who, WHO); } };
  const teamCall = async (body) => { const { data } = await sb.auth.getSession(); const t = data?.session?.access_token; if (!t) throw new Error("Sign in again first.");
    const res = await fetch(CFG.url + "/functions/v1/nis-team", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + t, apikey: CFG.key }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || "Couldn't reach the team service."); return j; };
  window.NIS_BACKUP = { // nightly copies (kept by the server) and a full copy for the partners
    now: () => cache,
    list: async () => { const { data, error } = await sb.from("nis_backups").select("day,at,docs").order("day", { ascending: false }); if (error) throw error; return data || []; },
    get: async (day) => { const { data, error } = await sb.from("nis_backups").select("data").eq("day", day).single(); if (error) throw error; return data.data; },
    full: async () => { await flush(); await pull(); const photos = {}; for (let from = 0; ; from += 20) { const { data, error } = await sb.from("nis_photos").select("id,data").order("id").range(from, from + 19); if (error) throw error; data.forEach((r) => (photos[r.id] = r.data)); if (data.length < 20) break; }
      return { app: "nayash-invoice-studio", v: 2, at: new Date().toISOString(), docs: cache, photos }; },
  };
  window.NIS_PERMS = {
    all: async () => { const { data, error } = await sb.from("nis_roles").select("role,perms,updated_at,updated_by"); if (error) throw error; return data || []; },
    set: async (role, perms) => { const { error } = await sb.rpc("nis_set_perms", { r: role, p: perms }); if (error) throw new Error(error.message); },
  };
  window.NIS_TEAM = {
    list: () => teamCall({ action: "list" }), save: (m) => teamCall({ action: "save", ...m }), reset: (email) => teamCall({ action: "reset", email }), remove: (email) => teamCall({ action: "remove", email }),
    clients: () => teamCall({ action: "client_list" }), clientSave: (c) => teamCall({ action: "client_save", ...c }), clientReset: (email) => teamCall({ action: "client_reset", email }), clientRemove: (email) => teamCall({ action: "client_remove", email }),
    photoAdd: async (id, data) => { const { error } = await sb.from("nis_photos").insert({ id, data }); if (error) throw error; },
    log: async ({ n = 200, before, path } = {}) => { let q = sb.from("nis_log").select("id,at,email,op,path,kind,summary,diff").order("id", { ascending: false }).limit(n); if (before) q = q.lt("id", before); if (path) q = q.eq("path", path); const { data, error } = await q; if (error) throw error; return data; },
    names: async () => { const { data, error } = await sb.from("nis_members").select("email,name"); if (error) throw error; return Object.fromEntries(data.filter((m) => m.name).map((m) => [m.email, m.name])); },
  };
  window.NIS_ENQ = { // people who wrote on the website, for partners only
    book: async () => { const { data, error } = await sb.rpc("enq_book", { p_since: null }); if (error) throw error; return data || {}; },
    do: async (item, kind, d) => { const { data, error } = await sb.rpc("enq_do", { p_ev: crypto.randomUUID(), p_item: item, p_kind: kind, p_data: d || {}, p_at: new Date().toISOString() }); if (error) throw error; return data; },
    open: async (path) => { const { data, error } = await sb.storage.from("enquiry-files").createSignedUrl(path, 300); if (error) throw error; return data.signedUrl; },
    set: async (k, v) => { const { error } = await sb.rpc("enq_setting", { p_k: k, p_v: v }); if (error) throw error; },
  };
  window.NIS_LINKS = {
    pins: async () => { const { data, error } = await sb.from("nis_client_links").select("contract_id,pin").eq("active", true).not("pin", "is", null); if (error) throw error; const m = {}; data.forEach((r) => r.pin && (m[r.contract_id] = r.pin)); return m; },
    pin: async (token, pin) => { const { error } = await sb.from("nis_client_links").update({ pin: pin || null, fails: 0, locked_until: null }).eq("token", token); if (error) throw error; },
    get: async (cid) => { const { data, error } = await sb.from("nis_client_links").select("token,active,created_at,last_opened_at,pin,locked_until").eq("contract_id", cid).eq("active", true).order("created_at", { ascending: false }).limit(1); if (error) throw error; return data[0] || null; },
    make: async (cid) => { const a = new Uint8Array(18); crypto.getRandomValues(a); const token = btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_"); const { error } = await sb.from("nis_client_links").insert({ token, contract_id: cid }); if (error) throw error; return { token, active: true }; },
    off: async (token) => { const { error } = await sb.from("nis_client_links").update({ active: false }).eq("token", token); if (error) throw error; },
    url: (token) => location.origin + location.pathname + "?c=" + token,
  };
  const tok = () => { const a = new Uint8Array(18); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_"); };
  window.NIS_SITES = {
    list: async () => { const { data, error } = await sb.from("nis_site_links").select("token,name,phone,contract_ids,active,created_at,last_used_at").eq("active", true).order("created_at"); if (error) throw error; return data; },
    make: async (name, phone, ids) => { const token = tok(); const { error } = await sb.from("nis_site_links").insert({ token, name, phone, contract_ids: ids }); if (error) throw error; return token; },
    off: async (token) => { const { error } = await sb.from("nis_site_links").update({ active: false }).eq("token", token); if (error) throw error; },
    url: (token) => location.origin + location.pathname + "?s=" + token,
  };
  const photoMemo = {};
  window.NIS_PHOTO = async (id) => { if (!id) return null; if (photoMemo[id]) return photoMemo[id]; const { data, error } = await sb.from("nis_photos").select("data").eq("id", id).maybeSingle(); if (error) throw error; return (photoMemo[id] = data?.data || null); };
  // phone alerts: this phone's push address is kept in public.nis_push; the server (nis-notify) sends to it at 9 every morning
  const VAPID = "BJCvU36I0BZiVmzEJSdYpVHeWu2jxsMfSLfMxp4QXGh0rRCVoFG-taNMzxCR9D_szRUH66gOQot5Rj0QmtqsaiI";
  const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
  const swReg = async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) return r; return navigator.serviceWorker.register("sw.js"); };
  // a new enquiry from the website rings the partners' phones at once: the same address, given to the enquiry service too
  const ringOn = async (s) => { if (ROLE?.role !== "admin" || !s) return; try { const { data } = await sb.rpc("enq_push_is", { p_endpoint: s.endpoint }); if (data !== true) await sb.rpc("enq_push_on", { p_endpoint: s.endpoint, p_sub: s.toJSON(), p_device: navigator.userAgent.slice(0, 120) }); } catch (e) { console.warn("ring", e); } };
  setTimeout(async () => { try { if (ROLE?.role === "admin" && window.NIS_PUSH && (await window.NIS_PUSH.isOn())) await ringOn(await (await swReg()).pushManager.getSubscription()); } catch {} }, 6000);
  window.NIS_PUSH = {
    isOn: async () => { const r = await swReg(); const s = await r.pushManager.getSubscription(); if (!s) return false; const { data } = await sb.from("nis_push").select("endpoint").eq("endpoint", s.endpoint).maybeSingle(); return !!data; },
    on: async () => {
      const perm = await Notification.requestPermission(); if (perm !== "granted") throw new Error("Alerts weren't allowed. Allow notifications for this app in your phone's settings.");
      const r = await swReg(); await navigator.serviceWorker.ready;
      let s = await r.pushManager.getSubscription(); if (!s) s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID) });
      const j = s.toJSON(), email = (WHO?.email || "").toLowerCase();
      const { error } = await sb.from("nis_push").upsert({ endpoint: j.endpoint, sub: j, email, device: navigator.userAgent.slice(0, 120) }); if (error) throw new Error("Couldn't save this phone: " + error.message);
      await ringOn(s);
      return true;
    },
    off: async () => { const r = await swReg(); const s = await r.pushManager.getSubscription(); if (s) { if (ROLE?.role === "admin") await Promise.resolve(sb.rpc("enq_push_off", { p_endpoint: s.endpoint })).catch(() => {}); await sb.from("nis_push").delete().eq("endpoint", s.endpoint); await s.unsubscribe().catch(() => {}); } },
    test: async () => { const { data } = await sb.auth.getSession(); const t = data?.session?.access_token; if (!t) throw new Error("Sign in again first.");
      const res = await fetch(CFG.url + "/functions/v1/nis-notify", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + t, apikey: CFG.key }, body: JSON.stringify({ mode: "test" }) });
      const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || "Couldn't send the test."); return j; },
  };
  // NAYO's brain: the nis-ai function answers questions and checks vendor bills (signed-in members only)
  window.NIS_AI = async (mode, payload, ms = 45000) => { const { data } = await sb.auth.getSession(); const t = data?.session?.access_token; if (!t) throw new Error("Sign in again first.");
    if (navigator.onLine === false) throw new Error("You're offline.");
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
    try { const res = await fetch(CFG.url + "/functions/v1/nis-ai", { method: "POST", signal: ac.signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + t, apikey: CFG.key }, body: JSON.stringify({ mode, ...payload }) });
      const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || "NAYO couldn't answer."); return j; }
    catch (e) { throw new Error(e?.name === "AbortError" ? "NAYO took too long. Try again." : e.message); } finally { clearTimeout(tm); } };
  window.claude = { use: async (n) => { if (n === "db") { await ready; return DB; } if (n === "user") { await ready; return USER; } return null; } };
})();
