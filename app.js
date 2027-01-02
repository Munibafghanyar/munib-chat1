import * as F from './fb.js';
import config from './config.js';
import { initCalls, watchCalls, startCall, isLive, inCall, hangUp } from './calls.js';

const app = document.getElementById('app'), viewer = document.getElementById('viewer'), dialog = document.getElementById('dialog');
const MAX_GROUP = 10;
let auth, db, me, chats = [], stopChats, stopMessages, openId = null, firstSnapshot = true, pushToken = '';
const people = {};   // uid -> { name, photo }

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => app.querySelector(s);
const isImage = s => typeof s === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s);
const avatar = (name, photo, cls = '') => isImage(photo) ? `<img class="avatar ${cls}" alt="" src="${photo}">` : `<div class="avatar ${cls}">${esc((name || '?').charAt(0).toUpperCase())}</div>`;

function note(text, onTap) {
  const n = document.getElementById('note');
  n.textContent = text;
  n.hidden = false;
  n.onclick = () => { n.hidden = true; onTap?.(); };
  clearTimeout(n.timer);
  n.timer = setTimeout(() => (n.hidden = true), 5000);
}
const MESSAGES = {
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
  'auth/weak-password': 'The password needs at least 6 characters.',
  'auth/invalid-email': 'That email address is not valid.',
  'auth/network-request-failed': 'No internet connection.',
  'auth/too-many-requests': 'Too many tries. Wait a few minutes.',
  'permission-denied': 'Permission denied. Publish the NEW Firestore rules.'
};
const fail = e => note(MESSAGES[e.code] || e.message);

/* ---------- sign in ---------- */
function showLogin() {
  app.innerHTML = `<header><b>Munib Chat</b></header><form class="form">
    <input id="name" placeholder="Your name (only for new accounts)" maxlength="40" autocomplete="name">
    <input id="email" type="email" placeholder="Email" required autocomplete="email">
    <input id="password" type="password" placeholder="Password" required minlength="6">
    <button value="in">Sign in</button><button value="up">Create account</button>
    <button type="button" class="link" id="reset">Forgot password?</button></form>`;
  $('form').onsubmit = async e => {
    e.preventDefault();
    const email = $('#email').value.trim(), password = $('#password').value, name = $('#name').value.trim();
    try {
      if (e.submitter.value === 'up') {
        if (!name) return note('Enter your name.');
        localStorage.setItem('munibchat.name', name);
        const { user } = await F.createUserWithEmailAndPassword(auth, email, password);
        await F.sendEmailVerification(user);
      } else await F.signInWithEmailAndPassword(auth, email, password);
    } catch (err) { fail(err); }
  };
  $('#reset').onclick = () => {
    const email = $('#email').value.trim();
    if (!email) return note('Type your email first.');
    F.sendPasswordResetEmail(auth, email).then(() => note('Password reset email sent.'), fail);
  };
}
function showVerify() {
  app.innerHTML = `<header><b>Confirm your email</b></header><div class="form">
    <p>We sent a link to <b>${esc(me.email)}</b>. Open it (check Spam too), then come back.</p>
    <button id="done">I have confirmed</button><button class="link" id="again">Send the email again</button><button class="link" id="out">Sign out</button></div>`;
  $('#done').onclick = async () => {
    try {
      await me.reload();
      if (!auth.currentUser.emailVerified) return note('Not confirmed yet.');
      await me.getIdToken(true);
      await enter();
    } catch (err) { fail(err); }
  };
  $('#again').onclick = () => F.sendEmailVerification(me).then(() => note('Sent.'), fail);
  $('#out').onclick = () => F.signOut(auth);
}

async function person(uid) {
  if (!people[uid]) {
    people[uid] = F.getDoc(F.doc(db, 'profiles', uid)).then(p => p.exists() ? p.data() : { name: 'Unknown' })
      .catch(() => { delete people[uid]; return { name: 'Unknown' }; });
    people[uid] = await people[uid];
  }
  return people[uid];
}
const other = chat => chat.members.find(u => u !== me.uid) || me.uid;
const title = chat => chat.group ? chat.name : (people[other(chat)]?.name || 'Chat');
const picture = chat => avatar(title(chat), chat.group ? '' : people[other(chat)]?.photo);

async function enter() {
  showChats();
  const email = me.email.toLowerCase();
  const ref = F.doc(db, 'profiles', me.uid);
  const mine = await F.getDoc(ref);
  const old = mine.exists() ? mine.data() : {};
  people[me.uid] = { name: old.name || (localStorage.getItem('munibchat.name') || email.split('@')[0]).slice(0, 40), photo: old.photo || '', username: old.username || '' };
  // Older profiles held the email address; rewrite them without it.
  if (!mine.exists() || 'email' in old) await F.setDoc(ref, people[me.uid]);
  F.setDoc(F.doc(db, 'directory', email), { uid: me.uid }).catch(fail);
  firstSnapshot = true;
  stopChats?.();
  stopChats = F.onSnapshot(F.query(F.collection(db, 'chats'), F.where('members', 'array-contains', me.uid)), async snap => {
    const list = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    await Promise.all(list.flatMap(c => c.group ? [] : [person(other(c))]));
    list.sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
    if (!firstSnapshot) announce(list);
    firstSnapshot = false;
    chats = list;
    if (!openId) drawChats(); else drawJoin();
    watchCalls(chats);
    const wanted = new URLSearchParams(location.search).get('chat');
    if (wanted && chats.some(c => c.id === wanted)) { history.replaceState(null, '', location.pathname); openChat(wanted); }
  }, fail);
  if (window.Notification?.permission === 'granted') enablePush().catch(() => {});
}

/* In-app banner for a new message in a chat that is not on screen. */
function announce(list) {
  for (const c of list) {
    const old = chats.find(o => o.id === c.id);
    const newer = c.lastText && (c.updatedAt?.toMillis() || 0) > (old?.updatedAt?.toMillis() || 0) && c.lastText !== old?.lastText;
    if (newer && c.id !== openId && !document.hidden && !inCall()) {
      navigator.vibrate?.(150);
      note(`${title(c)}: ${c.lastText}`, () => openChat(c.id));
    }
  }
}

/* ---------- chat list ---------- */
function showChats() {
  openId = null;
  stopMessages?.();
  app.innerHTML = `<header><b>Munib Chat</b><button id="new" aria-label="New chat">✎</button><button id="group" aria-label="New group">👥</button><button id="settings" aria-label="Settings">⚙</button></header><div class="list"></div>`;
  $('#new').onclick = newChat;
  $('#group').onclick = newGroup;
  $('#settings').onclick = showSettings;
  drawChats();
}
function drawChats() {
  const list = $('.list');
  if (!list) return;
  list.innerHTML = chats.map(c => `<div class="row" data-id="${esc(c.id)}">${picture(c)}<div><b>${esc(title(c))}</b><small>${isLive(c) ? '📞 Call in progress' : esc(c.lastText)}</small></div></div>`).join('')
    || '<p class="form">No chats yet. Press ✎, to search by Munib ID or email, or 👥 for a group.</p>';
  list.querySelectorAll('.row').forEach(r => (r.onclick = () => openChat(r.dataset.id)));
}

function ask(heading, fields, action) {
  dialog.innerHTML = `<form class="form" method="dialog"><b>${esc(heading)}</b>${fields}<button value="ok">OK</button><button value="cancel" class="link" formnovalidate>Cancel</button></form>`;
  dialog.querySelector('form').onsubmit = e => {
    if (e.submitter.value === 'ok') action(new FormData(e.target)).catch(fail);
  };
  dialog.showModal();
}
const ID_PATTERN = /^[a-z][a-z0-9_]{3,19}$/;
/* Finds a person by Munib ID (@name) or by email address. Only an exact match is returned. */
async function findUid(value) {
  value = value.trim().toLowerCase();
  const byEmail = value.indexOf('@') > 0;
  const key = byEmail ? value : value.replace(/^@/, '');
  if (byEmail ? key.includes('/') : !ID_PATTERN.test(key)) throw new Error('Type a Munib ID (like @ahmad) or an email address.');
  const found = await F.getDoc(F.doc(db, byEmail ? 'directory' : 'usernames', key));
  if (!found.exists()) throw new Error(byEmail ? `No account for ${key}.` : `Nobody has the ID @${key}.`);
  if (found.data().uid === me.uid) throw new Error('That is you.');
  return found.data().uid;
}
async function saveId(value) {
  const id = value.trim().toLowerCase().replace(/^@/, ''), p = people[me.uid];
  if (!ID_PATTERN.test(id)) throw new Error('Use 4 to 20 letters (a-z), numbers or _, starting with a letter.');
  if (id === p.username) return;
  if ((await F.getDoc(F.doc(db, 'usernames', id))).exists()) throw new Error(`@${id} is already taken.`);
  const next = { name: p.name, photo: p.photo || '', username: id };
  const batch = F.writeBatch(db);
  batch.set(F.doc(db, 'usernames', id), { uid: me.uid });
  if (p.username) batch.delete(F.doc(db, 'usernames', p.username));
  batch.set(F.doc(db, 'profiles', me.uid), next);
  await batch.commit();
  people[me.uid] = next;
  note(`Your ID is now @${id}`);
  showSettings();
}
function newChat() {
  const own = people[me.uid]?.username;
  ask('Find people', `<input name="who" placeholder="Munib ID (@name) or email" autocapitalize="none" required><small>${own ? 'Your ID: @' + esc(own) : 'Create your own ID in Settings ⚙.'}</small>`, async data => {
    const uid = await findUid(data.get('who'));
    const members = [me.uid, uid].sort(), id = members.join('_');
    const found = await person(uid);
    if (!chats.some(c => c.id === id)) {
      if (!confirm(`Start a chat with ${found.name}${found.username ? ' (@' + found.username + ')' : ''}?`)) return;
      await F.setDoc(F.doc(db, 'chats', id), { members, lastText: '', updatedAt: F.serverTimestamp() });
    }
    openChat(id);
  });
}
function newGroup() {
  ask('New group', '<input name="name" placeholder="Group name" maxlength="40" required><input name="emails" placeholder="IDs or emails, separated by commas" autocapitalize="none" required>', async data => {
    const uids = await Promise.all(data.get('emails').split(/[,;\s]+/).filter(Boolean).map(findUid));
    const members = [...new Set([me.uid, ...uids])];
    if (members.length > MAX_GROUP) throw new Error(`A group can have ${MAX_GROUP} people.`);
    const ref = await F.addDoc(F.collection(db, 'chats'), { group: true, name: data.get('name').trim(), admin: me.uid, members, lastText: 'Group created', updatedAt: F.serverTimestamp() });
    openChat(ref.id);
  });
}

/* ---------- conversation ---------- */
function drawJoin() {
  const join = $('#join'), chat = chats.find(c => c.id === openId);
  if (join) join.hidden = !isLive(chat) || inCall();
}
function openChat(id, count = 40) {
  const chat = chats.find(c => c.id === id);
  if (!chat) return setTimeout(() => chats.some(c => c.id === id) && openChat(id), 400);
  openId = id;
  stopMessages?.();
  app.innerHTML = `<header><button id="back" aria-label="Back">←</button>${picture(chat)}<b>${esc(title(chat))}</b>
    <button id="voice" aria-label="Voice call">📞</button><button id="video" aria-label="Video call">🎥</button>${chat.group ? '<button id="info" aria-label="Group info">⋮</button>' : ''}</header>
    <button id="join" hidden>📞 Join the call</button><div id="messages"></div>
    <form id="composer"><label title="Send a photo">📷<input id="photo" type="file" accept="image/*" hidden></label>
    <input id="text" placeholder="Message" maxlength="2000" autocomplete="off"><button aria-label="Send">➤</button></form>`;
  history.state?.chat || history.pushState({ chat: true }, '');
  applyBackground();
  drawJoin();
  const call = video => startCall(chats.find(c => c.id === id), video);
  $('#back').onclick = () => history.back();
  $('#voice').onclick = () => call(false);
  $('#video').onclick = () => call(true);
  $('#join').onclick = () => call(chats.find(c => c.id === id)?.call?.video);
  $('#info')?.addEventListener('click', () => groupInfo(id).catch(fail));
  $('#composer').onsubmit = e => {
    e.preventDefault();
    const box = $('#text'), text = box.value.trim();
    if (!text) return;
    box.value = '';
    box.focus();
    send(id, text, '').catch(err => { fail(err); if (!box.value) box.value = text; });
  };
  $('#photo').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { await send(id, '', await shrink(file, 1080, 500000)); }
    catch (err) { fail(err); }
  };
  listen(id, count);
}

/* Only new or changed messages are drawn, which keeps long chats quick. */
function listen(id, count) {
  const box = $('#messages'), nodes = new Map();
  stopMessages = F.onSnapshot(F.query(F.collection(db, 'chats', id, 'messages'), F.orderBy('at', 'desc'), F.limit(count)), { includeMetadataChanges: true }, snap => {
    const stick = !box.childElementCount || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const list = snap.docs.slice().reverse(), seen = new Set();
    const group = chats.find(c => c.id === id)?.group;
    let previous = null;
    for (const d of list) {
      const m = d.data({ serverTimestamps: 'estimate' }), mine = m.from === me.uid;
      const state = mine ? (d.metadata.hasPendingWrites ? '🕓' : '✓') : '';
      seen.add(d.id);
      let el = nodes.get(d.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'msg' + (mine ? ' mine' : '');
        el.innerHTML = `${group && !mine ? '<b></b>' : ''}${isImage(m.image) ? `<img alt="Photo" src="${m.image}">` : ''}<span dir="auto">${esc(m.text)}</span><time></time>`;
        const img = el.querySelector('img');
        if (img) {
          img.onload = () => { if (stick) box.scrollTop = box.scrollHeight; };
          img.onclick = () => { viewer.querySelector('img').src = img.src; viewer.hidden = false; };
        }
        if (mine) el.querySelector('time').onclick = () => {
          if (confirm('Delete this message for everyone?')) F.deleteDoc(F.doc(db, 'chats', id, 'messages', d.id)).catch(fail);
        };
        const label = el.querySelector('b');
        if (label) person(m.from).then(p => (label.textContent = p.name));
        nodes.set(d.id, el);
      }
      el.querySelector('time').textContent = `${m.at.toDate().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ${state}`;
      const after = previous ? previous.nextSibling : box.firstChild;
      if (el !== after) box.insertBefore(el, after);
      previous = el;
    }
    nodes.forEach((el, key) => { if (!seen.has(key)) { el.remove(); nodes.delete(key); } });
    box.querySelector('#older')?.remove();
    if (list.length === count) {
      const more = document.createElement('button');
      more.id = 'older'; more.className = 'link'; more.textContent = 'Load older messages';
      more.onclick = () => openChat(id, count + 40);
      box.prepend(more);
    }
    if (stick) box.scrollTop = box.scrollHeight;
  }, fail);
}

async function send(chatId, text, image) {
  await Promise.all([
    F.addDoc(F.collection(db, 'chats', chatId, 'messages'), { from: me.uid, text, image, at: F.serverTimestamp() }),
    F.setDoc(F.doc(db, 'chats', chatId), { lastText: image ? '📷 Photo' : text.slice(0, 80), updatedAt: F.serverTimestamp() }, { merge: true })
  ]);
  push(chatId, 'message');
}

async function groupInfo(id) {
  const chat = chats.find(c => c.id === id);
  const list = await Promise.all(chat.members.map(person));
  const admin = chat.admin === me.uid;
  dialog.innerHTML = `<form class="form" method="dialog"><b>${esc(chat.name)}</b><div>${list.map(p => esc(p.name)).join('<br>')}</div>
    ${admin ? '<input name="who" placeholder="Add a member: @id or email" autocapitalize="none"><button value="add">Add member</button>' : ''}
    <button value="leave" class="danger" formnovalidate>Leave group</button><button value="close" class="link" formnovalidate>Close</button></form>`;
  dialog.querySelector('form').onsubmit = async e => {
    const act = e.submitter.value, who = e.target.elements.who?.value;
    try {
      if (act === 'add' && who) {
        const uid = await findUid(who);
        if (chat.members.length >= MAX_GROUP) throw new Error('The group is full.');
        await F.updateDoc(F.doc(db, 'chats', id), { members: F.arrayUnion(uid), updatedAt: F.serverTimestamp() });
        note('Member added.');
      } else if (act === 'leave' && confirm('Leave this group?')) {
        history.back();
        await F.updateDoc(F.doc(db, 'chats', id), { members: F.arrayRemove(me.uid), updatedAt: F.serverTimestamp() });
      }
    } catch (err) { fail(err); }
  };
  dialog.showModal();
}

/* ---------- settings: profile picture, background, notifications ---------- */
const BACKGROUNDS = ['', '#cfe8d5', '#f6e0c9', '#e7d9f5', 'linear-gradient(160deg,#a1c4fd,#c2e9fb)', 'linear-gradient(160deg,#0f2027,#2c5364)'];
function applyBackground() {
  const box = $('#messages'), bg = localStorage.getItem('munibchat.bg') || '';
  if (!box) return;
  box.style.background = isImage(bg) ? `url("${bg}") center / cover` : BACKGROUNDS.includes(bg) ? bg : '';
}
function setBackground(value) {
  try { localStorage.setItem('munibchat.bg', value); note('Background saved.'); }
  catch { note('That picture is too large.'); }
}
function showSettings() {
  openId = 'settings';
  const p = people[me.uid] || { name: '' };
  const allowed = window.Notification?.permission === 'granted';
  app.innerHTML = `<header><button id="back" aria-label="Back">←</button><b>Settings</b></header><div class="form">
    ${avatar(p.name, p.photo, 'big')}<label class="link">Change profile picture: <input id="pic" type="file" accept="image/*"></label>
    <input id="myname" maxlength="40" value="${esc(p.name)}" aria-label="Your name"><button id="save">Save name</button>
    <b>Your Munib ID</b><input id="myid" maxlength="21" autocapitalize="none" placeholder="@yourname" value="${p.username ? '@' + esc(p.username) : ''}" aria-label="Your Munib ID"><button id="saveid">Save ID</button><small>Share this ID so people can find you.</small>
    <b>Chat background</b><div class="swatches">${BACKGROUNDS.map((b, i) => `<button data-bg="${i}" aria-label="Background ${i + 1}" style="background:${b || 'var(--chat)'}"></button>`).join('')}</div>
    <label>Or use your own photo: <input id="bgfile" type="file" accept="image/*"></label>
    <b>Notifications</b><button id="notify">${allowed ? 'Notifications are allowed (tap to refresh)' : 'Turn on notifications'}</button>
    <button id="out" class="danger">Sign out</button>
    <small>Munib Chat, version 2.1. Messages are not end-to-end encrypted.</small></div>`;
  history.state?.chat || history.pushState({ chat: true }, '');
  $('#back').onclick = () => history.back();
  const saveProfile = async changes => {
    const next = { name: p.name, photo: p.photo || '', username: p.username || '', ...changes };
    await F.setDoc(F.doc(db, 'profiles', me.uid), next);
    people[me.uid] = next;
    note('Saved.');
    showSettings();
  };
  $('#save').onclick = () => { const name = $('#myname').value.trim(); if (name) saveProfile({ name }).catch(fail); };
  $('#saveid').onclick = () => saveId($('#myid').value).catch(fail);
  $('#pic').onchange = async e => { if (e.target.files[0]) shrink(e.target.files[0], 240, 60000).then(photo => saveProfile({ photo })).catch(fail); };
  $('#bgfile').onchange = async e => { if (e.target.files[0]) shrink(e.target.files[0], 1000, 400000).then(setBackground).catch(fail); };
  app.querySelectorAll('[data-bg]').forEach(b => (b.onclick = () => setBackground(BACKGROUNDS[+b.dataset.bg])));
  $('#notify').onclick = () => enablePush(true).catch(fail);
  $('#out').onclick = async () => {
    await hangUp();
    if (pushToken) await F.setDoc(F.doc(db, 'tokens', me.uid), { tokens: F.arrayRemove(pushToken) }, { merge: true }).catch(() => {});
    F.signOut(auth);
  };
}

/* ---------- notifications ---------- */
async function enablePush(asked) {
  if (!('Notification' in window)) throw new Error('This browser has no notifications.');
  if (asked && await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked. Allow them in your phone settings.');
  if (!config.vapidKey || !config.pushUrl) { if (asked) note('Finish the notification steps in UPDATE.md (config.js is still empty).'); return; }
  const M = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js');
  pushToken = await M.getToken(M.getMessaging(), { vapidKey: config.vapidKey, serviceWorkerRegistration: await navigator.serviceWorker.ready });
  await F.setDoc(F.doc(db, 'tokens', me.uid), { tokens: F.arrayUnion(pushToken) }, { merge: true });
  if (asked) note('Notifications are on.');
}
/* Asks your Google Script to notify the other members. */
async function push(chatId, kind) {
  if (!config.pushUrl) return;
  try {
    await fetch(config.pushUrl, { method: 'POST', mode: 'no-cors', keepalive: true, body: JSON.stringify({ idToken: await me.getIdToken(), chatId, kind }) });
  } catch { /* the message itself is already saved */ }
}

/* Photos are reduced in the phone so each fits in one free database record. */
async function shrink(file, largest, maxLength) {
  const bitmap = await createImageBitmap(file);
  for (let size = largest; size >= 120; size = Math.round(size * 0.75)) {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.72);
    if (data.length <= maxLength) return data;
  }
  throw new Error('This photo is too large.');
}

/* ---------- start ---------- */
viewer.onclick = () => (viewer.hidden = true);
window.addEventListener('popstate', () => { if (openId) showChats(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (me && e.data?.chatId) openChat(e.data.chatId); });
}
const firebase = F.initializeApp(config);
auth = F.getAuth(firebase);
// Keeps messages on the phone, so chats open immediately and work on a weak connection.
db = F.initializeFirestore(firebase, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
initCalls({ db, me: () => me, title, fail, push, name: uid => person(uid).then(p => p.name) });
F.onAuthStateChanged(auth, user => {
  me = user;
  stopChats?.();
  stopMessages?.();
  chats = [];
  openId = null;
  viewer.hidden = true;
  if (!user) showLogin();
  else if (!user.emailVerified) showVerify();
  else enter().catch(fail);
});
