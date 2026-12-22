/* Listings admin: Google sign-in (owner only) and add / edit / duplicate / delete of supply and demand listings.
   Security is enforced by firestore.rules on Google's side; the checks here only shape the screen.
   admin.html?demo=1 runs the same screen against throw-away sample data, with no sign-in and nothing published. */
const $ = (id) => document.getElementById(id);
const cfg = window.KABANI_FIREBASE || {};
const data = JSON.parse($('admin-data').textContent);
const names = Object.fromEntries(data.commodities.map((c) => [c.slug, c.name]));
const hints = Object.fromEntries(data.commodities.map((c) => [c.slug, c.hint]));
const order = Object.fromEntries(data.commodities.map((c, i) => [c.slug, i]));
const demo = new URLSearchParams(location.search).has('demo');
const views = ['admin-setup', 'admin-signin', 'admin-denied', 'admin-app'];
const show = (id) => views.forEach((v) => { $(v).hidden = v !== id; });
let verifyApi = null; // set once Firebase is ready: resend the verification link / refresh after it was opened

for (const n of data.countries) { const o = document.createElement('option'); o.value = n; $('country-list').append(o); }
(function shipmentSuggestions() {
  const now = new Date(), list = $('when-list');
  const add = (v) => { const o = document.createElement('option'); o.value = v; list.append(o); };
  add('Immediately'); add('Within 30 days');
  for (let i = 1; i <= 12; i++) add(new Date(now.getFullYear(), now.getMonth() + i, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }));
  for (let i = 1; i <= 4; i++) { const q = Math.floor(now.getMonth() / 3) + i; add('Q' + (((q - 1) % 4) + 1) + ' ' + (now.getFullYear() + Math.floor((q - 1) / 4))); }
  add('Flexible');
})();

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isoDay = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); // local date, as typed in the browser
const fmtAdded = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? (+m[3]) + ' ' + MONTHS[+m[2] - 1] + ' ' + m[1] : '—'; };

let store = null, listings = [], requests = [], tab = 'supply', editing = null, reqFilter = 'pending';
const picked = new Set(); // commodity slicer: nothing ticked shows everything

/* ---------- data layers ---------- */
const REQ_SAMPLE = [
  { kind: 'demand', commodity: 'coffee', otherCommodity: '', origin: 'Ethiopia', volume: '2 20 ft containers', quality: 'Arabica, Screen 17/18', specs: 'Variety: Arabica\nGrade / screen size: Screen 17/18\nCrop year: 2026/27\nProcess: Washed\nCertifications: Fairtrade', frequency: 'Monthly', incoterm: 'CIF (Cost, Insurance and Freight)', payment: 'Letter of credit (L/C) at sight', paymentDetails: 'Confirmed by a European bank', docs: 'coa,phyto,cert-origin,fairtrade', portLoading: 'Djibouti', portDestination: 'Rotterdam, Netherlands', when: 'Q1 2027', destination: 'Rotterdam, Netherlands', details: 'Samples must be approved before contract.', name: 'Maria Keller', company: 'Keller Roasters AG', email: 'maria@example.com', phone: '+41 79 123 45 67', status: 'pending', createdAt: new Date(Date.now() - 36e5 * 5) },
  { kind: 'supply', commodity: 'other', otherCommodity: 'Cashew nuts', origin: 'Tanzania', volume: '1 container weekly', quality: 'W320 kernels', when: 'Flexible', incoterm: 'FOB, CIF', payment: 'Bank transfer (T/T) in advance', docs: 'export-licence,phyto,coa,past-deals,~Letter from the cooperative', destination: '', details: 'Packed in 22.68 kg cartons.', name: 'Joseph Mwangi', company: 'Mwangi Agro Ltd', email: 'joseph@example.com', phone: '+255 712 345 678', status: 'pending', createdAt: new Date(Date.now() - 36e5 * 30) },
];
const SAMPLE = [
  { type: 'supply', commodity: 'coffee', origin: 'Kenya', volume: '40 t per month', quality: 'Arabica AA, screen 17+', when: 'October to December', details: 'Washed, FAQ grade. Cupping samples can be sent on request.' },
  { type: 'supply', commodity: 'tea', origin: 'Kenya', volume: '2 containers per month', quality: 'BP1 black tea', when: 'Flexible', details: 'Orthodox and CTC available. Packed in paper sacks.' },
  { type: 'supply', commodity: 'macadamia', origin: 'Kenya', volume: '1 container per month', quality: 'Style 1 kernels', when: 'Flexible', incoterms: 'FOB, CIF', docs: 'export-licence:g,export-permit:o,phyto:o,coa:g,aflatoxin:r,haccp:r,globalgap:r,title:g,warehouse-receipt:o', details: 'Friend of the family, farm in Embu County.' },
  { type: 'supply', commodity: 'avocado', origin: 'Tanzania', volume: '1 container weekly', quality: 'Hass, size 18 to 22', when: 'April to September', details: 'Packed in 4 kg cartons, palletised.' },
  { type: 'demand', commodity: 'coffee', origin: 'Ethiopia', volume: '2 containers', quality: 'Arabica, specialty grade', when: 'Q1 2027', port: 'Rotterdam', country: 'Netherlands', incoterms: 'CIF, CIP', docs: 'coa,phyto,cert-origin,ico-cert,fairtrade', details: 'Buyer wants samples approved before contract.' },
  { type: 'demand', commodity: 'urea', origin: '', volume: '5,000 t', quality: '46% nitrogen, granular', when: 'March 2027', port: 'Mombasa', country: 'Kenya', details: 'Bagged in 50 kg, or bulk. Origin open.' },
];

/* ---------- sign-in lifetime: a sign-in is valid for 30 days, then it ends ----------
   'kabani-admin-seen' holds the time of the sign-in. Activity does not extend it. site.js reads the same key. */
const IDLE_MS = 30 * 24 * 60 * 60 * 1000;
let signOutNow = () => {};
const seenAt = () => { try { return Number(localStorage.getItem('kabani-admin-seen')) || 0; } catch (e) { return 0; } };
const touch = () => { try { localStorage.setItem('kabani-admin-seen', String(Date.now())); } catch (e) { /* storage blocked */ } };
const idleExpired = () => { const t = seenAt(); return t > 0 && Date.now() - t > IDLE_MS; };
const expire = () => {
  try { localStorage.removeItem('kabani-admin'); localStorage.removeItem('kabani-admin-seen'); } catch (e) { /* storage blocked */ }
  $('admin-timeout').hidden = false; // shown on the sign-in card once the sign-out lands
  return signOutNow();
};
(function watchSession() {
  setInterval(() => { if (!demo && store && store.live && idleExpired()) expire(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !demo && store && store.live && idleExpired()) expire(); });
})();

function demoStore() {
  let seq = 0, rows = [];
  try { rows = JSON.parse(sessionStorage.getItem('kabani-demo') || 'null') || []; } catch (e) { /* storage blocked */ }
  if (!rows.length) rows = SAMPLE.map((r, i) => ({ ...r, added: isoDay(new Date(Date.now() - [0, 3, 9, 14, 1, 20][i] * 864e5)), id: 'd' + (++seq) }));
  seq = rows.length + 100;
  const notes = {};
  let reqs = REQ_SAMPLE.map((r, i) => ({ ...r, id: 'q' + i }));
  const keep = () => { try { sessionStorage.setItem('kabani-demo', JSON.stringify(rows)); } catch (e) { /* ignore */ } };
  return {
    live: false,
    async load() { return rows.map((r) => ({ ...r })); },
    async save(id, payload) { if (!id) id = 'd' + (++seq); if (rows.some((r) => r.id === id)) rows = rows.map((r) => (r.id === id ? { ...payload, id } : r)); else rows.push({ ...payload, id }); keep(); return id; },
    async loadNotes(id) { return { ...(notes[id] || {}) }; },
    async saveNotes(id, n) { notes[id] = { ...n }; },
    async remove(id) { rows = rows.filter((r) => r.id !== id); delete notes[id]; keep(); },
    async removeAll() { rows = []; keep(); },
    async loadRequests() { return reqs.map((r) => ({ ...r })); },
    async decide(id, status, listing) { if (listing) rows.push({ ...listing, id: 'd' + (++seq) }); reqs = reqs.map((r) => (r.id === id ? { ...r, status } : r)); keep(); },
    async importSeed() { /* not needed in preview */ },
  };
}

async function firebaseStore(onUser) {
  const base = 'https://www.gstatic.com/firebasejs/11.0.2/';
  const [{ initializeApp }, A, F] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')]);
  const app = initializeApp({ apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId });
  const auth = A.getAuth(app), db = F.getFirestore(app);
  $('admin-signin-btn').addEventListener('click', async () => {
    touch(); $('admin-timeout').hidden = true; // a fresh sign-in starts a fresh 30 days
    const provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ login_hint: cfg.ownerEmail, hd: cfg.ownerEmail.split('@')[1] });
    try { $('admin-error').hidden = true; await A.signInWithPopup(auth, provider); }
    catch (e) { $('admin-error').textContent = 'Sign-in did not complete (' + (e.code || e.message) + ').'; $('admin-error').hidden = false; }
  });
  /* Email sign-in: we send a one-time sign-in link to the admin address; opening it signs in. */
  const KEY = 'kabani-signin-email', form = $('admin-email-form'), emailInput = $('admin-email-input');
  emailInput.value = cfg.ownerEmail;                       // only the owner can sign in, so the email is fixed and never typed
  let finishing = A.isSignInWithEmailLink(auth, location.href);
  const sent = (m) => { const p = $('admin-sent'); p.textContent = m || ''; p.hidden = !m; };
  const fail = (m) => { $('admin-error').textContent = m || ''; $('admin-error').hidden = !m; };
  const finish = async (email) => {
    touch();
    try { await A.signInWithEmailLink(auth, email, location.href); try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } history.replaceState(null, '', location.pathname); finishing = false; }
    catch (e) { fail('That sign-in link did not work (' + (e.code || e.message) + '). It may have expired or been used already. Request a new one.'); finishing = false; history.replaceState(null, '', location.pathname); $('admin-link-btn').hidden = false; $('admin-more').hidden = false; $('admin-alt').hidden = false; }
  };
  if (finishing) {
    $('admin-signin-title').textContent = 'Finish signing in';
    $('admin-signin-lead').textContent = 'Finishing your sign-in…';
    let saved = ''; try { saved = localStorage.getItem(KEY) || ''; } catch (e) { /* ignore */ }
    finish(saved || cfg.ownerEmail);
  }
  const codeInput = $('admin-code-input');
  const ownerOnly = () => {
    const email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) { fail('Enter a valid email address.'); return ''; }
    if (email.toLowerCase() !== cfg.ownerEmail.toLowerCase()) { fail('This email does not have admin access.'); return ''; }
    return email;
  };
  if (finishing) { $('admin-link-btn').hidden = true; $('admin-more').hidden = true; $('admin-alt').hidden = true; }
  form.addEventListener('submit', async (e) => {            // email + access code
    e.preventDefault(); fail(''); sent('');
    const email = ownerOnly(); if (!email) return;
    touch(); $('admin-timeout').hidden = true;
    if (finishing) { await finish(email); return; }
    if (!codeInput.value) { fail('Enter your access code.'); return; }
    const btn = $('admin-code-btn'); btn.disabled = true;
    try { await A.signInWithEmailAndPassword(auth, email, codeInput.value); codeInput.value = ''; }
    catch (err) {
      const c = err.code || '';
      fail(c === 'auth/invalid-credential' || c === 'auth/wrong-password' || c === 'auth/user-not-found' || c === 'auth/invalid-login-credentials' ? 'That access code is not right. Forgot it? Use the email link instead.'
        : c === 'auth/too-many-requests' ? 'Too many attempts. Wait a few minutes, or use the email link below.'
        : c === 'auth/operation-not-allowed' ? 'Access codes are not switched on in Firebase yet. Use Google or the sign-in link for now.'
        : 'Could not sign in (' + (c || err.message) + ').');
    }
    btn.disabled = false;
  });
  $('admin-link-btn').addEventListener('click', async () => {  // forgot the code, or none yet: email a one-time link
    fail(''); sent('');
    const email = ownerOnly(); if (!email) return;
    touch(); $('admin-timeout').hidden = true;
    const btn = $('admin-link-btn'); btn.disabled = true;
    try {
      await A.sendSignInLinkToEmail(auth, email, { url: location.origin + location.pathname, handleCodeInApp: true });
      try { localStorage.setItem(KEY, email); } catch (x) { /* ignore */ }
      sent('Check your inbox: we sent a sign-in link to ' + email + '. Open it on this device. It can take a minute, and check spam too.');
    } catch (err) {
      fail(err.code === 'auth/operation-not-allowed' ? 'Email sign-in is not switched on in Firebase yet. Use Google for now.' : 'Could not send the link (' + (err.code || err.message) + ').');
    }
    btn.disabled = false;
  });
  /* Access code: set or change it while signed in. The code becomes the password of the same account, so nothing else changes. */
  const dlg = $('code-dialog'), cform = $('code-form'), cerr = $('code-error'), cok = $('code-ok');
  const cokDefault = cok.textContent;
  $('admin-code-open').addEventListener('click', () => { cform.reset(); cerr.hidden = true; cok.hidden = true; cok.textContent = cokDefault; dlg.showModal(); $('code-new').focus(); });
  $('code-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  cform.addEventListener('submit', async (e) => {
    e.preventDefault(); cerr.hidden = true; cok.hidden = true;
    const a1 = $('code-new').value, a2 = $('code-repeat').value, user = auth.currentUser;
    const bad = (m) => { cerr.textContent = m; cerr.hidden = false; };
    if (!user) return bad('Sign in first.');
    if (a1.length < 8) return bad('Use at least 8 characters.');
    if (a1.toLowerCase() === (user.email || '').toLowerCase()) return bad('The code cannot be your email address.');
    if (a1 !== a2) return bad('The two codes do not match.');
    const btn = $('code-save'); btn.disabled = true;
    try {
      if (user.providerData.some((p) => p.providerId === 'password')) await A.updatePassword(user, a1);
      else await A.linkWithCredential(user, A.EmailAuthProvider.credential(user.email, a1));
      cform.reset(); cok.hidden = false;
      await user.reload();
      if (!user.emailVerified) { // saving a code can reset the verified flag: send the link now so the next sign-in is not blocked
        try { await A.sendEmailVerification(user, { url: location.origin + location.pathname }); cok.textContent = 'Saved. Your email now needs verifying once: we sent you a link. Open it, then reload this page.'; } catch (x) { /* the denied page offers it again */ }
      }
    } catch (err) {
      const c = err.code || '';
      bad(c === 'auth/requires-recent-login' ? 'For safety, sign out and sign in again, then set the code.'
        : c === 'auth/operation-not-allowed' ? 'Access codes are not switched on in Firebase yet (Authentication > Sign-in method > Email/Password).'
        : c === 'auth/weak-password' ? 'That code is too weak. Use at least 8 characters.' : 'Could not save the code (' + (c || err.message) + ').');
    }
    btn.disabled = false;
  });
  $('admin-signout').addEventListener('click', () => A.signOut(auth));
  signOutNow = () => A.signOut(auth);
  verifyApi = {
    send: () => A.sendEmailVerification(auth.currentUser, { url: location.origin + location.pathname }),
    refresh: async () => { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); location.reload(); }
  };
  const vmsg = (m, bad) => { const p = $('admin-verify-msg'); p.textContent = m || ''; p.hidden = !m; p.style.color = bad ? '#9B2C1F' : ''; };
  $('admin-verify-send').addEventListener('click', async () => {
    const btn = $('admin-verify-send'); btn.disabled = true; vmsg('');
    try { await verifyApi.send(); vmsg('Sent. Open the link in the email (check spam too), then click "I opened the link, continue".'); }
    catch (err) { vmsg(err.code === 'auth/too-many-requests' ? 'Too many requests. Wait a few minutes and try again.' : 'Could not send the link (' + (err.code || err.message) + ').', true); }
    btn.disabled = false;
  });
  $('admin-verify-done').addEventListener('click', async () => {
    vmsg('');
    try { await verifyApi.refresh(); } catch (err) { vmsg('Could not refresh (' + (err.code || err.message) + '). Sign out and in again.', true); }
  });
  const markLive = () => { sessionStorage.setItem('kabani-live', '1'); return F.setDoc(F.doc(db, 'meta', 'live'), { updatedAt: F.serverTimestamp() }, { merge: true }); };
  const api = {
    live: true,
    async load() { const snap = await F.getDocs(F.collection(db, 'listings')); return snap.docs.map((d) => ({ id: d.id, ...d.data() })); },
    async save(id, payload) {
      if (id) await F.setDoc(F.doc(db, 'listings', id), payload); else id = (await F.addDoc(F.collection(db, 'listings'), payload)).id;
      await markLive(); return id;
    },
    // Private notes and links per document live in their own owner-only collection, never in the public listing.
    async loadNotes(id) { try { const d = await F.getDoc(F.doc(db, 'listingPrivate', id)); return d.exists() ? JSON.parse(d.data().notes || '{}') : {}; } catch (e) { return {}; } },
    async saveNotes(id, n) { const ref = F.doc(db, 'listingPrivate', id); if (Object.keys(n).length) await F.setDoc(ref, { notes: JSON.stringify(n) }); else await F.deleteDoc(ref); },
    async remove(id) { await F.deleteDoc(F.doc(db, 'listings', id)); try { await F.deleteDoc(F.doc(db, 'listingPrivate', id)); } catch (e) { /* none */ } await markLive(); },
    async loadRequests() { const snap = await F.getDocs(F.collection(db, 'submissions')); return snap.docs.map((d) => { const x = d.data(); return { id: d.id, ...x, createdAt: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate() : null }; }); },
    async decide(id, status, listing) {
      if (listing) { await F.addDoc(F.collection(db, 'listings'), listing); await markLive(); }
      await F.updateDoc(F.doc(db, 'submissions', id), { status, decidedAt: F.serverTimestamp() });
    },
    async removeAll() {
      const snap = await F.getDocs(F.collection(db, 'listings'));
      for (let i = 0; i < snap.docs.length; i += 400) { const b = F.writeBatch(db); snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
      try { const pn = await F.getDocs(F.collection(db, 'listingPrivate')); for (let i = 0; i < pn.docs.length; i += 400) { const b = F.writeBatch(db); pn.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); } } catch (e) { /* none yet */ }
      await markLive();
    },
    async importSeed() {
      const batch = F.writeBatch(db), col = F.collection(db, 'listings');
      const pick = (t, r) => ({ type: t, commodity: r.commodity, origin: r.origin || '', volume: r.volume || '', quality: r.quality || '', when: r.when || '', details: r.details || '', added: isoDay(), ...(t === 'demand' ? { port: r.port || '', country: r.country || '' } : {}) });
      for (const r of data.seed.supply) batch.set(F.doc(col), pick('supply', r));
      for (const r of data.seed.demand) batch.set(F.doc(col), pick('demand', r));
      batch.set(F.doc(db, 'meta', 'live'), { updatedAt: F.serverTimestamp() }, { merge: true });
      await batch.commit(); sessionStorage.setItem('kabani-live', '1');
    },
  };
  store = api;
  A.onAuthStateChanged(auth, onUser);
  return api;
}

/* ---------- documents and Incoterms ----------
   A listing stores two plain strings: incoterms ("FOB, CIF") and docs ("export-permit:g,phyto:o" for supply, "coa,phyto" for demand).
   Document names come from documents.json; a name starting with ~ is a custom document typed in here.
   Colours (supply only): r = to be verified, o = in verification, g = verified. Private notes and links never go in the listing. */
const DOCS = data.docs, STATUS = { r: 'To be verified', o: 'In verification', g: 'Verified' };
const docNames = {};
for (const set of [DOCS.base, ...Object.values(DOCS.profiles)]) for (const g of Object.keys(set)) for (const it of set[g]) if (!docNames[it.key]) docNames[it.key] = it.name;
const cleanName = (v) => v.replace(/[,:|~]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
function docName(key, origin) {
  if (key[0] === '~') return key.slice(1);
  return ((DOCS.countries[origin] || {}).rename || {})[key] || docNames[key] || key;
}
function docCatalogue(slug, origin) {
  const seen = new Set(), out = [], sets = [DOCS.base, ...(DOCS.commodities[slug] || []).map((p) => DOCS.profiles[p] || {})];
  for (const g of DOCS.groups) {
    const items = [];
    for (const set of sets) for (const it of set[g.id] || []) if (!seen.has(it.key)) { seen.add(it.key); items.push({ key: it.key, name: docName(it.key, origin), hint: it.hint || '' }); }
    if (items.length) out.push({ id: g.id, name: g.name, items });
  }
  return out;
}
const decodeDocs = (str) => String(str || '').split(',').filter(Boolean).map((x) => { const m = /^(.*?)(?::([rog]))?$/.exec(x); return { key: m[1], status: m[2] || 'r' }; });
let docsDlg = null;
function docsDialog() {
  if (docsDlg) return docsDlg;
  const d = document.createElement('dialog'); d.className = 'login-dialog docs-dialog'; d.setAttribute('aria-labelledby', 'docs-dlg-title');
  d.innerHTML = '<button type="button" class="login-close" aria-label="Close">&times;</button><h2 id="docs-dlg-title"></h2><p class="login-lead docs-dlg-sub"></p><ul class="docs-dlg-list"></ul><p class="docs-legend docs-dlg-legend"><span><i class="dot dot-r"></i>To be verified</span><span><i class="dot dot-o"></i>In verification</span><span><i class="dot dot-g"></i>Verified</span></p>';
  d.querySelector('.login-close').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  document.body.append(d); docsDlg = d; return d;
}
function openDocs(l, items) {
  const d = docsDialog(), supply = l.type === 'supply';
  d.querySelector('h2').textContent = supply ? 'Documents available' : 'Documents required';
  d.querySelector('.docs-dlg-sub').textContent = [names[l.commodity] || l.commodity, l.origin].filter(Boolean).join(' · ') + ' · ' + items.length + (items.length === 1 ? ' document' : ' documents');
  const ul = d.querySelector('.docs-dlg-list'); ul.textContent = '';
  for (const it of items) {
    const li = document.createElement('li'), nm = document.createElement('span'); nm.textContent = docName(it.key, l.origin);
    if (supply) { const dot = document.createElement('i'); dot.className = 'dot dot-' + it.status; li.append(dot); }
    li.append(nm);
    if (supply) { const st = document.createElement('span'); st.className = 'docs-dlg-status'; st.textContent = STATUS[it.status]; li.append(st); }
    ul.append(li);
  }
  d.querySelector('.docs-dlg-legend').hidden = !supply;
  d.showModal();
}
function docSummary(l) {   // a button under the commodity name that opens the list, or nothing when no documents are listed
  const items = decodeDocs(l.docs);
  if (!items.length) return text('');
  const b = document.createElement('button'); b.type = 'button'; b.className = 'docs-btn';
  b.textContent = l.type === 'demand' ? 'See documents required' : 'See documents available';
  b.addEventListener('click', () => openDocs(l, items));
  return b;
}

/* ---------- screen ---------- */
const text = (s) => document.createTextNode(s);
function cell(content, label) {
  const td = document.createElement('td'); if (label) td.setAttribute('data-label', label);
  td.append(typeof content === 'string' ? text(content) : content); return td;
}
function button(label, cls, fn) {
  const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label; b.addEventListener('click', fn); return b;
}

async function load() {
  listings = await store.load();
  try { requests = await store.loadRequests(); } catch (e) { requests = []; $('req-error').textContent = 'Requests could not be loaded yet (' + (e.code || e.message) + '). If this says permission-denied, publish the updated firestore.rules in Firebase.'; $('req-error').hidden = false; }
  $('admin-import').hidden = !store.live || listings.length > 0 || !(data.seed.supply.length + data.seed.demand.length) || sessionStorage.getItem('kabani-live') === '1';
  render();
}

function render() {
  for (const t of ['supply', 'demand']) $('count-' + t).textContent = listings.filter((l) => l.type === t).length;
  renderRequestBadge();
  if (tab === 'requests') { renderRequests(); return; }
  const isDemand = tab === 'demand';
  const all = listings.filter((l) => l.type === tab);
  const rows = all.filter((l) => !picked.size || picked.has(l.commodity)).sort((a, b) => (order[a.commodity] ?? 99) - (order[b.commodity] ?? 99) || (a.origin || '').localeCompare(b.origin || ''));
  $('admin-thead').innerHTML = '<tr><th>Commodity</th><th>Origin</th><th>Volume</th><th>Quality</th><th>Shipment</th><th>Incoterms</th>' + (isDemand ? '<th>Destination</th>' : '') + '<th>Date added</th><th><span class="sr-only">Actions</span></th></tr>';
  const tbody = $('admin-tbody'); tbody.textContent = '';
  for (const l of rows) {
    const tr = document.createElement('tr');
    const name = document.createElement('span'); name.className = 'row-name'; name.textContent = names[l.commodity] || l.commodity;
    const nameCell = cell(name); nameCell.className = 'cell-name';
    if (l.details) { const n = document.createElement('span'); n.className = 'row-note'; n.textContent = l.details; nameCell.append(n); }
    const dsum = docSummary(l); if (typeof dsum !== 'string' && dsum.nodeType === 1) nameCell.append(dsum);
    tr.append(nameCell, cell(l.origin || (isDemand ? 'Any' : 'Shared on request'), 'Origin'), cell(l.volume || '', 'Volume'), cell(l.quality || 'On request', 'Quality'), cell(l.when || 'Flexible', 'Shipment'), cell(l.incoterms || 'On request', 'Incoterms'));
    if (isDemand) tr.append(cell([l.port, l.country].filter(Boolean).join(', '), 'Destination'));
    const added = cell(fmtAdded(l.added), 'Date added'); added.className = 'cell-date'; tr.append(added);
    const actions = document.createElement('td'); actions.className = 'col-go';
    const group = document.createElement('div'); group.className = 'admin-row-actions';
    group.append(button('Edit', 'panel-showall', () => fill(l, true)), button('Duplicate', 'panel-showall', () => fill(l, false)), button('Delete', 'panel-showall admin-del', () => remove(l)));
    actions.append(group);
    tr.append(actions); tbody.append(tr);
  }
  const empty = $('admin-empty');
  empty.hidden = rows.length > 0; empty.textContent = '';
  $('admin-list-title').textContent = (isDemand ? 'Demand' : 'Supply') + ' listings' + (picked.size ? ' (' + rows.length + ' of ' + all.length + ')' : '');
  document.querySelector('.admin-table').closest('.market-card').hidden = rows.length === 0;
  $('admin-wipe-row').hidden = listings.length === 0;
  if (!rows.length) {
    if (picked.size && all.length) {
      empty.append('Nothing matches this selection. ');
      empty.append(button('Show all commodities', 'slicer-link', () => setPicked([])));
    } else empty.append('No ' + tab + ' listings yet. Add the first one above.');
  }
  $('admin-form-title').textContent = (editing ? 'Edit this ' : 'Add a ') + tab + ' listing';
  $('admin-form-sub').textContent = isDemand ? 'Something a buyer is looking for. Suppliers can offer against it.' : 'Something we can source and offer to buyers.';
  $('admin-save').textContent = editing ? 'Save changes' : 'Add listing';
  $('admin-cancel').hidden = !editing;
  $('l-origin').textContent = isDemand ? 'Preferred country of origin' : 'Country of origin';
  $('f-origin').placeholder = isDemand ? 'Optional, leave empty if open' : 'Start typing, e.g. Kenya';
  $('l-when').textContent = isDemand ? 'Needed by / shipment date' : 'Date of export / shipment';
  document.querySelectorAll('[data-demand]').forEach((el) => { el.hidden = !isDemand; });
  $('l-inco').textContent = isDemand ? 'Incoterms requested' : 'Incoterms offered';
  $('n-inco').textContent = isDemand ? 'Tick every shipping term the buyer accepts.' : 'Tick every shipping term the supplier can offer.';
  $('l-docs').textContent = isDemand ? 'Documents required' : 'Documents available';
  $('n-docs').textContent = isDemand ? 'Tick the documents this buyer requires. Visitors see the names.' : 'Tick the documents the supplier says they hold. Each one starts as To be verified. Move it to In verification, then Verified, once you have checked it. Visitors see the names and the colour, never the files.';
  renderDocs();
  setHint();
}

function setHint() { $('f-quality').placeholder = hints[$('f-commodity').value] || 'Grade, specification or standard'; }
function counter() { $('details-count').textContent = $('f-details').value.length + ' / 600'; }
function notice(msg, link) {
  const p = $('admin-notice'); p.textContent = msg || ''; p.hidden = !msg;
  if (msg && link) { const a = document.createElement('a'); a.href = link.href; a.textContent = link.text; p.append(' ', a); }
}
function formError(msg) { const p = $('admin-form-error'); p.textContent = msg || ''; p.hidden = !msg; }

function setTab(t) {
  tab = t; editing = null; $('admin-form').reset(); clearExtras(); formError(''); notice('');
  for (const x of ['supply', 'demand', 'requests']) { $('atab-' + x).setAttribute('aria-selected', x === t ? 'true' : 'false'); $('atab-' + x).tabIndex = x === t ? 0 : -1; }
  $('admin-listings-view').hidden = t === 'requests'; $('admin-requests-view').hidden = t !== 'requests';
  render(); counter();
}
$('atab-supply').addEventListener('click', () => setTab('supply'));
$('atab-demand').addEventListener('click', () => setTab('demand'));
$('atab-requests').addEventListener('click', () => setTab('requests'));

/* checklist: state lives in docState, the screen is rebuilt from it */
const docState = new Map(), openGroups = new Set(['licences']);
let loadedNotes = {}, docCountry = '';
const incoBox = $('f-inco');
for (const t of DOCS.incoterms) {
  const lab = document.createElement('label'); lab.className = 'chip chip-sm'; lab.title = t.name;
  const i = document.createElement('input'); i.type = 'checkbox'; i.value = t.code;
  const sp = document.createElement('span'); sp.textContent = t.code; lab.append(i, sp); incoBox.append(lab);
}
const getInco = () => [...incoBox.querySelectorAll('input:checked')].map((i) => i.value).join(', ');
const setInco = (str) => { const a = String(str || '').split(',').map((x) => x.trim()); incoBox.querySelectorAll('input').forEach((i) => { i.checked = a.includes(i.value); }); };
const encodeDocs = () => [...docState].map(([k, d]) => (tab === 'supply' ? k + ':' + d.status : k)).join(',');
const currentOrigin = () => { const o = $('f-origin').value.trim(); return DOCS.countries[o] ? o : ''; };
function clearExtras() { docState.clear(); loadedNotes = {}; setInco(''); }

function renderDocs() {
  const isDemand = tab === 'demand', origin = currentOrigin(); docCountry = origin;
  const cat = docCatalogue($('f-commodity').value, origin), valid = new Set(cat.flatMap((g) => g.items.map((i) => i.key)));
  for (const k of [...docState.keys()]) if (k[0] !== '~' && !valid.has(k)) docState.delete(k);
  const customs = [...docState.keys()].filter((k) => k[0] === '~');
  if (customs.length) cat.push({ id: 'other', name: 'Other documents', items: customs.map((k) => ({ key: k, name: k.slice(1), hint: '' })) });
  const wrap = $('doc-groups'); wrap.textContent = '';
  for (const g of cat) {
    const det = document.createElement('details'); det.className = 'doc-group'; det.open = openGroups.has(g.id) || g.items.some((i) => docState.has(i.key));
    det.addEventListener('toggle', () => { if (det.open) openGroups.add(g.id); else openGroups.delete(g.id); });
    const sm = document.createElement('summary'), gn = document.createElement('span'), cnt = document.createElement('em'); gn.textContent = g.name; sm.append(gn, cnt); det.append(sm);
    const count = () => { const n = g.items.filter((i) => docState.has(i.key)).length; cnt.textContent = n ? n + ' ticked' : ''; };
    for (const it of g.items) {
      const row = document.createElement('div'); row.className = 'doc-row';
      const lab = document.createElement('label'); lab.className = 'doc-check';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = docState.has(it.key);
      const nm = document.createElement('span'); nm.className = 'doc-name'; nm.textContent = it.name; lab.append(cb, nm); row.append(lab);
      if (it.hint) { const h = document.createElement('small'); h.textContent = it.hint; row.append(h); }
      const ctl = document.createElement('div'); ctl.className = 'doc-ctl'; row.append(ctl);
      const paint = () => {
        ctl.textContent = ''; const st = docState.get(it.key); ctl.hidden = !st || isDemand; if (!st || isDemand) return;
        const dot = document.createElement('i'); dot.className = 'dot dot-' + st.status;
        const se = document.createElement('select'); se.setAttribute('aria-label', 'Status of ' + it.name);
        for (const [v, t] of Object.entries(STATUS)) { const o = document.createElement('option'); o.value = v; o.textContent = t; se.append(o); }
        se.value = st.status; se.addEventListener('change', () => { st.status = se.value; dot.className = 'dot dot-' + se.value; });
        const note = document.createElement('input'); note.type = 'text'; note.className = 'doc-note'; note.maxLength = 300; note.value = st.note;
        note.placeholder = 'Private note or link to the file (only you see this)'; note.setAttribute('aria-label', 'Private note for ' + it.name);
        note.addEventListener('input', () => { st.note = note.value; });
        ctl.append(dot, se, note);
      };
      cb.addEventListener('change', () => {
        if (cb.checked) docState.set(it.key, { status: 'r', note: '' }); else docState.delete(it.key);
        if (g.id === 'other' && !cb.checked) row.remove(); else paint();
        count();
      });
      paint(); det.append(row);
    }
    count(); wrap.append(det);
  }
}
function addCustomDoc() {
  const input = $('doc-custom-input'), n = cleanName(input.value); if (!n) return;
  if (!docState.has('~' + n)) docState.set('~' + n, { status: 'r', note: '' });
  input.value = ''; openGroups.add('other'); renderDocs();
}
$('doc-custom-add').addEventListener('click', addCustomDoc);
$('doc-custom-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomDoc(); } });

const sel = $('f-commodity');
for (const c of data.commodities) { const o = document.createElement('option'); o.value = c.slug; o.textContent = c.name; sel.append(o); }
sel.addEventListener('change', () => { setHint(); renderDocs(); });
$('f-origin').addEventListener('input', () => { if (currentOrigin() !== docCountry) renderDocs(); });
$('f-details').addEventListener('input', counter);

async function fill(l, edit) {
  editing = edit ? l.id : null; notice(''); formError('');
  sel.value = l.commodity;
  for (const k of ['origin', 'volume', 'quality', 'when', 'port', 'country', 'details']) $('f-' + k).value = l[k] || '';
  docState.clear(); loadedNotes = l.type === 'supply' ? await store.loadNotes(l.id) : {};
  for (const d of decodeDocs(l.docs)) docState.set(d.key, { status: d.status, note: loadedNotes[d.key] || '' });
  setInco(l.incoterms);
  render(); counter();
  $('admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('f-volume').focus({ preventScroll: true });
}
$('admin-cancel').addEventListener('click', () => { editing = null; $('admin-form').reset(); clearExtras(); formError(''); render(); counter(); });

$('admin-form').addEventListener('submit', async (e) => {
  e.preventDefault(); formError(''); notice('');
  const v = (k) => $('f-' + k).value.trim();
  const payload = { type: tab, commodity: sel.value, origin: v('origin'), volume: v('volume'), quality: v('quality'), when: v('when'), details: v('details'), incoterms: getInco(), docs: encodeDocs() };
  if (payload.docs.length > 1200) { formError('Too many documents ticked for one listing. Untick a few, or shorten the custom names.'); return; }
  const notes = {};
  if (tab === 'supply') for (const [k, d] of docState) if (d.note.trim()) notes[k] = d.note.trim().slice(0, 300);
  const prev = editing && listings.find((x) => x.id === editing);
  payload.added = (prev && prev.added) || isoDay(); // set once when the listing is created; kept on later edits
  if (tab === 'demand') { payload.port = v('port'); payload.country = v('country'); }
  for (const [field, label] of [['origin', 'Country of origin'], ['country', 'Destination country']]) {
    const place = payload[field];
    if (place && !data.countries.includes(place)) { formError('"' + place + '" is not a country on the map. Pick one from the suggestions in "' + label + '" so it shows up on the map (for example Netherlands, or United States of America).'); return; }
  }
  const wasEditing = !!editing;
  try {
    const savedId = await store.save(editing, payload);
    let notesFailed = false;
    if (Object.keys(notes).length || Object.keys(loadedNotes).length) { try { await store.saveNotes(savedId, notes); } catch (x) { notesFailed = true; } }
    editing = null; $('admin-form').reset(); clearExtras(); await load(); counter();
    if (notesFailed) notice('Listing saved, but the private notes could not be saved. Publish the latest firestore.rules in Firebase, then save again.');
    else if (store.live) notice(wasEditing ? 'Changes saved.' : 'Listing added.', { href: 'market.html', text: 'See it on the Commodities page' });
    else notice((wasEditing ? 'Changes saved' : 'Listing added') + ' in the preview list. Nothing was published.');
  } catch (err) { formError('Could not save (' + (err.code || err.message) + '). Check that you are signed in with the owner account and that firestore.rules is published.'); }
});

$('admin-wipe').addEventListener('click', async () => {
  const n = listings.length;
  if (!n || !confirm('Delete all ' + n + ' listings, supply and demand? This cannot be undone.')) return;
  try { await store.removeAll(); await load(); }
  catch (err) { formError('Could not delete the listings (' + (err.code || err.message) + ').'); }
});
async function remove(l) {
  if (!confirm('Delete the ' + (names[l.commodity] || l.commodity) + ' listing? This cannot be undone.')) return;
  try { await store.remove(l.id); notice('Listing deleted.'); await load(); }
  catch (err) { formError('Could not delete (' + (err.code || err.message) + ').'); }
}

$('admin-import-btn').addEventListener('click', async () => {
  formError('');
  try { await store.importSeed(); await load(); }
  catch (err) { formError('Import failed (' + (err.code || err.message) + ').'); }
});

/* ---------- start ---------- */
(async function start() {
  counter();
  if (demo) {
    $('admin-preview').hidden = false; store = demoStore(); show('admin-app'); await load(); return;
  }
  if (!cfg.projectId) { show('admin-setup'); return; }
  try {
    await firebaseStore(async (user) => {
      $('admin-user').hidden = !user;
      const remember = (on) => { try { if (on) localStorage.setItem('kabani-admin', '1'); else localStorage.removeItem('kabani-admin'); } catch (e) { /* storage blocked */ } };
      if (!user) { remember(false); try { localStorage.removeItem('kabani-admin-seen'); } catch (e) { /* ignore */ } show('admin-signin'); return; }
      $('admin-email').textContent = user.email;
      const owner = user.email && user.email.toLowerCase() === cfg.ownerEmail.toLowerCase() && user.emailVerified;
      if (!owner) {
        remember(false);
        const needsVerify = !!user.email && user.email.toLowerCase() === cfg.ownerEmail.toLowerCase() && !user.emailVerified;
        $('admin-denied-default').hidden = needsVerify; $('admin-verify').hidden = !needsVerify;
        show('admin-denied'); return;
      }
      if (idleExpired()) { await expire(); return; } // the 30 days are over: the saved sign-in is no longer valid
      if (!seenAt()) touch();
      remember(true); show('admin-app'); await load();
    });
  } catch (err) {
    show('admin-signin'); $('admin-error').textContent = 'Could not reach the sign-in service (' + (err.message || err) + ').'; $('admin-error').hidden = false;
  }
})();

/* ---------- requests from visitors ---------- */
const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
function renderRequestBadge() {
  const n = requests.filter((r) => r.status === 'pending').length;
  const b = $('count-requests'); b.textContent = n; b.classList.toggle('has-new', n > 0);
}
const INCO_CODES = DOCS.incoterms.map((t) => t.code);
const reqIncoterms = (r) => (String(r.incoterm || '').match(/[A-Z]{3}/g) || []).filter((c, i, a) => INCO_CODES.includes(c) && a.indexOf(c) === i).join(', ');
const reqKeys = (r) => String(r.docs || '').split(',').map((x) => x.trim()).filter(Boolean);
const reqDocs = (r) => reqKeys(r).map((k) => (r.kind === 'supply' ? k + ':r' : k)).join(',');   // a supplier's documents all start as "To be verified"
function reqError(m) { const p = $('req-error'); p.textContent = m || ''; p.hidden = !m; }
async function decide(r, status) {
  reqError('');
  let listing = null;
  if (status === 'accepted') {
    let slug = r.commodity;
    if (slug === 'other') { const pick = document.getElementById('map-' + r.id); slug = pick ? pick.value : ''; if (!slug) { reqError('Choose the closest commodity for "' + (r.otherCommodity || 'this request') + '" before accepting.'); return; } }
    const origin = /^any$/i.test(r.origin || '') ? '' : (r.origin || '');
    listing = { type: r.kind, commodity: slug, origin, volume: r.volume || '', quality: r.quality || '', when: r.when || '', details: [r.commodity === 'other' && r.otherCommodity ? r.otherCommodity : '', r.specs ? String(r.specs).split('\n').join('. ') : '', r.frequency ? 'Frequency: ' + r.frequency : '', r.payment ? 'Payment: ' + r.payment + (r.paymentDetails ? ' (' + r.paymentDetails + ')' : '') : '', r.portLoading ? 'Port of loading: ' + r.portLoading : '', (r.kind === 'supply' && (r.portDestination || r.destination)) ? 'Port of destination: ' + (r.portDestination || r.destination) + (r.destinationCountry ? ', ' + r.destinationCountry : '') : '', r.details || ''].filter(Boolean).join('. '), added: isoDay(), incoterms: reqIncoterms(r), docs: reqDocs(r) };
    if (r.kind === 'demand') { listing.port = r.portDestination || r.destination || ''; listing.country = r.destinationCountry || ''; }
    listing.details = listing.details.slice(0, 600);
  }
  try { await store.decide(r.id, status, listing); await load(); }
  catch (err) { reqError('Could not save the decision (' + (err.code || err.message) + ').'); }
}
function renderRequests() {
  for (const st of ['pending', 'accepted', 'rejected']) $('rc-' + st).textContent = requests.filter((r) => r.status === st).length;
  [...$('req-filter').children].forEach((b) => b.setAttribute('aria-pressed', b.dataset.status === reqFilter ? 'true' : 'false'));
  const box = $('req-list'); box.textContent = '';
  const rows = requests.filter((r) => r.status === reqFilter).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const empty = $('req-empty'); empty.hidden = rows.length > 0;
  empty.textContent = reqFilter === 'pending' ? 'No pending requests. New ones appear here as soon as someone sends one.' : 'Nothing here yet.';
  for (const r of rows) {
    const card = el('article', 'req-item');
    const head = el('div', 'req-item-head');
    head.append(el('span', 'mm-badge ' + (r.kind === 'supply' ? 'is-sup' : 'is-dem'), r.kind === 'supply' ? 'Supply offer' : 'Purchase request'));
    head.append(el('span', 'req-date', r.createdAt ? 'Received ' + r.createdAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' at ' + r.createdAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''));
    card.append(head);
    card.append(el('h3', 'req-name', r.commodity === 'other' ? (r.otherCommodity || 'Other') + ' (other)' : (names[r.commodity] || r.commodity)));
    const grid = el('dl', 'req-grid');
    const add = (k, v) => { if (!v) return; const d = el('div'); d.append(el('dt', null, k), el('dd', null, v)); grid.append(d); };
    add('Origin', r.origin); add('Volume', r.volume); add('Quality', r.quality); add('Shipment', r.when); add('Frequency', r.frequency); add('Shipping terms', r.incoterm); add('Payment', r.payment); add('Payment details', r.paymentDetails); add('Destination country', r.destinationCountry); add('Port of loading', r.portLoading); add('Port of destination', r.portDestination || r.destination);
    card.append(grid);
    if (r.specs) { const sp = el('dl', 'req-grid req-specs'); for (const line of String(r.specs).split('\n')) { const i = line.indexOf(': '); if (i < 0) continue; const d = el('div'); d.append(el('dt', null, line.slice(0, i)), el('dd', null, line.slice(i + 2))); sp.append(d); } card.append(sp); }
    const dk = reqKeys(r);
    if (dk.length) {
      const dd = el('div', 'req-docs'); dd.append(el('strong', null, r.kind === 'supply' ? 'Documents offered (' + dk.length + ')' : 'Documents required (' + dk.length + ')'));
      const ul = el('ul'); for (const k of dk) ul.append(el('li', null, docName(k, r.origin))); dd.append(ul); card.append(dd);
    }
    if (r.details) card.append(el('p', 'req-details', r.details));
    const who = el('div', 'req-contact');
    who.append(el('strong', null, r.name || 'Unknown'));
    if (r.company) who.append(el('span', null, r.company));
    if (r.email) { const a = el('a', null, r.email); a.href = 'mailto:' + encodeURIComponent(r.email).replace(/%40/g, '@'); who.append(a); }
    if (r.phone) { const a = el('a', null, r.phone); a.href = 'tel:' + r.phone.replace(/[^+\d]/g, ''); who.append(a); }
    card.append(who);
    const act = el('div', 'req-actions');
    if (reqFilter === 'pending') {
      if (r.commodity === 'other') {
        const lab = el('label', 'req-map', 'List it under ');
        const pick = document.createElement('select'); pick.id = 'map-' + r.id;
        const o0 = el('option', null, 'Choose a commodity'); o0.value = ''; pick.append(o0);
        for (const c of data.commodities) { const o = el('option', null, c.name); o.value = c.slug; pick.append(o); }
        lab.append(pick); act.append(lab);
      }
      act.append(button('Accept and publish', 'row-go row-go-solid', () => decide(r, 'accepted')), button('Reject', 'panel-showall admin-del', () => decide(r, 'rejected')));
    } else if (reqFilter === 'rejected') act.append(button('Move back to pending', 'panel-showall', () => decide(r, 'pending')));
    else act.append(el('span', 'req-date', 'Added to the ' + (r.kind === 'supply' ? 'supply' : 'demand') + ' list'));
    card.append(act); box.append(card);
  }
}
[...$('req-filter').children].forEach((b) => b.addEventListener('click', () => { reqFilter = b.dataset.status; renderRequests(); }));

/* ---------- commodity slicer (same control as the public Commodities page) ---------- */
(function slicer() {
  const btn = $('slicer-btn'), panel = $('slicer-panel'), clearBtn = $('slicer-clear'), label = btn.querySelector('.slicer-label');
  const boxes = [...panel.querySelectorAll('input[type="checkbox"][value]')], topicBoxes = [...panel.querySelectorAll('input[data-topic]')];
  const setOpen = (o) => { panel.hidden = !o; btn.setAttribute('aria-expanded', String(o)); };
  btn.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('click', (e) => { if (!panel.hidden && !e.target.closest('.slicer')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { setOpen(false); btn.focus(); } });
  const fromBoxes = () => setPicked(boxes.filter((b) => b.checked).map((b) => b.value));
  boxes.forEach((b) => b.addEventListener('change', fromBoxes));
  topicBoxes.forEach((tb) => tb.addEventListener('change', () => {
    const t = data.topics.find((x) => x.id === tb.dataset.topic);
    boxes.forEach((b) => { if (t.slugs.includes(b.value)) b.checked = tb.checked; });
    fromBoxes();
  }));
  clearBtn.addEventListener('click', () => setPicked([]));
  window.__syncSlicer = () => {
    boxes.forEach((b) => { b.checked = picked.has(b.value); });
    for (const tb of topicBoxes) {
      const t = data.topics.find((x) => x.id === tb.dataset.topic), n = t.slugs.filter((s) => picked.has(s)).length;
      tb.checked = n === t.slugs.length; tb.indeterminate = n > 0 && n < t.slugs.length;
    }
    const a = [...picked];
    label.textContent = !a.length ? 'All commodities' : a.length === 1 ? names[a[0]] : a.length + ' commodities';
    btn.classList.toggle('is-filtered', a.length > 0); clearBtn.hidden = !a.length;
  };
})();
function setPicked(slugs) { picked.clear(); slugs.forEach((s) => picked.add(s)); window.__syncSlicer(); render(); }
