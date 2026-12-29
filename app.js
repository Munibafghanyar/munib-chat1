import config from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendEmailVerification,
  sendPasswordResetEmail, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, doc, getDoc, setDoc, addDoc, deleteDoc, collection, query, where, orderBy, limit, onSnapshot,
  serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const app = document.getElementById('app');
const viewer = document.getElementById('viewer');
let auth, db, me, chats = [], stopChats, stopMessages, openId = null;
const names = {};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => app.querySelector(s);

function note(text) {
  const n = document.getElementById('note');
  n.textContent = text;
  n.hidden = false;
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
  'permission-denied': 'Permission denied. Check that the Firestore rules are published.'
};
const fail = e => note(MESSAGES[e.code] || e.message);

/* ---------- sign in ---------- */
function showLogin() {
  app.innerHTML = `<header><b>Munib Chat</b></header><form class="form">
    <input id="name" placeholder="Your name (only for new accounts)" maxlength="40" autocomplete="name">
    <input id="email" type="email" placeholder="Email" required autocomplete="email">
    <input id="password" type="password" placeholder="Password" required minlength="6">
    <button value="in">Sign in</button><button value="up">Create account</button>
    <button type="button" class="link" id="reset">Forgot password?</button><button type="button" class="link" id="about">About Munib Chat</button></form>`;
  $('#about').onclick = showAbout;
  $('form').onsubmit = async e => {
    e.preventDefault();
    const email = $('#email').value.trim(), password = $('#password').value, name = $('#name').value.trim();
    try {
      if (e.submitter.value === 'up') {
        if (!name) return note('Enter your name.');
        localStorage.setItem('munibchat.name', name);
        const { user } = await createUserWithEmailAndPassword(auth, email, password);
        await sendEmailVerification(user);
      } else await signInWithEmailAndPassword(auth, email, password);
    } catch (err) { fail(err); }
  };
  $('#reset').onclick = () => {
    const email = $('#email').value.trim();
    if (!email) return note('Type your email first.');
    sendPasswordResetEmail(auth, email).then(() => note('Password reset email sent.'), fail);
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
  $('#again').onclick = () => sendEmailVerification(me).then(() => note('Sent.'), fail);
  $('#out').onclick = () => signOut(auth);
}

async function enter() {
  const email = me.email.toLowerCase();
  const mine = await getDoc(doc(db, 'profiles', me.uid));
  const name = mine.exists() ? mine.data().name : (localStorage.getItem('munibchat.name') || email.split('@')[0]).slice(0, 40);
  if (!mine.exists()) await setDoc(doc(db, 'profiles', me.uid), { name, email });
  await setDoc(doc(db, 'directory', email), { uid: me.uid });
  names[me.uid] = name;
  stopChats?.();
  stopChats = onSnapshot(query(collection(db, 'chats'), where('members', 'array-contains', me.uid)), async snap => {
    const list = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    await Promise.all(list.map(c => loadName(other(c))));
    chats = list.sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
    if (!openId) drawChats();
  }, fail);
  showChats();
}

const other = chat => chat.members.find(u => u !== me.uid) || me.uid;
async function loadName(uid) {
  if (names[uid]) return;
  const p = await getDoc(doc(db, 'profiles', uid));
  names[uid] = p.exists() ? p.data().name : 'Unknown';
}

/* ---------- chat list ---------- */
function showChats() {
  openId = null;
  stopMessages?.();
  app.innerHTML = `<header><b>Munib Chat</b><button id="about" aria-label="About Munib Chat">ⓘ</button><button id="new">＋ New</button><button id="out">Sign out</button></header><div class="list"></div>`;
  $('#about').onclick = showAbout;
  $('#new').onclick = newChat;
  $('#out').onclick = () => signOut(auth);
  drawChats();
}
function drawChats() {
  const list = $('.list');
  if (!list) return;
  list.innerHTML = chats.map(c => {
    const n = names[other(c)];
    return `<div class="row" data-id="${esc(c.id)}"><div class="avatar">${esc(n.charAt(0).toUpperCase())}</div><div><b>${esc(n)}</b><small>${esc(c.lastText)}</small></div></div>`;
  }).join('') || '<p class="form">No chats yet. Press ＋ New and type your friend\'s email. Your friend must create an account first.</p>';
  list.querySelectorAll('.row').forEach(r => (r.onclick = () => openChat(r.dataset.id, other(chats.find(c => c.id === r.dataset.id)))));
}

async function newChat() {
  const email = prompt("Your friend's email:")?.trim().toLowerCase();
  if (!email) return;
  if (email === me.email.toLowerCase()) return note('That is your own email.');
  if (email.includes('/')) return note('That email address is not valid.');
  try {
    const found = await getDoc(doc(db, 'directory', email));
    if (!found.exists()) return note('No account with that email. Ask your friend to sign up first.');
    const uid = found.data().uid, members = [me.uid, uid].sort(), id = members.join('_');
    await loadName(uid);
    if (!chats.some(c => c.id === id)) await setDoc(doc(db, 'chats', id), { members, lastText: '', updatedAt: serverTimestamp() });
    openChat(id, uid);
  } catch (err) { fail(err); }
}

function showAbout() {
  alert('Munib Chat\nVersion 1.0\n\nSimple chat for sending text messages and photos.\nMessages are stored in Google Firebase and are not end-to-end encrypted.');
}

/* ---------- conversation ---------- */
function openChat(id, uid, count = 40) {
  openId = id;
  stopMessages?.();
  app.innerHTML = `<header><button id="back" aria-label="Back">←</button><b>${esc(names[uid])}</b></header><div id="messages"></div>
    <form id="composer"><label title="Send a photo">📷<input id="photo" type="file" accept="image/*" hidden></label>
    <input id="text" placeholder="Message" maxlength="2000" autocomplete="off"><button aria-label="Send">➤</button></form>`;
  history.state?.chat || history.pushState({ chat: true }, '');
  $('#back').onclick = () => history.back();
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
    try {
      note('Sending photo…');
      await send(id, '', await shrink(file));
      note('Photo sent.');
    } catch (err) { fail(err); }
  };
  const box = $('#messages');
  stopMessages = onSnapshot(query(collection(db, 'chats', id, 'messages'), orderBy('at', 'desc'), limit(count)), snap => {
    const stick = !box.childElementCount || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const list = snap.docs.map(d => ({ id: d.id, waiting: d.metadata.hasPendingWrites, ...d.data({ serverTimestamps: 'estimate' }) })).reverse();
    box.innerHTML = (snap.size === count ? '<button class="link" id="older">Load older messages</button>' : '') + list.map(m =>
      `<div class="msg ${m.from === me.uid ? 'mine' : ''}" data-id="${esc(m.id)}">${m.image.startsWith('data:image/jpeg;base64,') ? `<img alt="Photo" src="${esc(m.image)}">` : ''}<span dir="auto">${esc(m.text)}</span><time>${m.at.toDate().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} ${m.from === me.uid ? (m.waiting ? '🕓' : '✓') : ''}</time></div>`).join('');
    box.querySelector('#older')?.addEventListener('click', () => openChat(id, uid, count + 40));
    box.querySelectorAll('img').forEach(img => {
      img.onload = () => { if (stick) box.scrollTop = box.scrollHeight; };
      img.onclick = () => { viewer.querySelector('img').src = img.src; viewer.hidden = false; };
    });
    box.querySelectorAll('.msg.mine time').forEach(t => (t.onclick = () => {
      if (confirm('Delete this message for both of you?')) deleteDoc(doc(db, 'chats', id, 'messages', t.parentElement.dataset.id)).catch(fail);
    }));
    if (stick) box.scrollTop = box.scrollHeight;
  }, fail);
}

async function send(chatId, text, image) {
  await addDoc(collection(db, 'chats', chatId, 'messages'), { from: me.uid, text, image, at: serverTimestamp() });
  await setDoc(doc(db, 'chats', chatId), { lastText: image ? '📷 Photo' : text.slice(0, 80), updatedAt: serverTimestamp() }, { merge: true });
}

/* Photos are reduced in the phone so each fits in one free database record. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  for (let size = 1280; size >= 400; size = Math.round(size * 0.75)) {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.75);
    if (data.length <= 700000) return data;
  }
  throw new Error('This photo is too large to send.');
}

/* ---------- start ---------- */
viewer.onclick = () => (viewer.hidden = true);
window.addEventListener('popstate', () => { if (openId) showChats(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

if (config.apiKey === 'PASTE_HERE') {
  app.innerHTML = '<div class="form"><b>Setup needed</b><p>Put your Firebase values in config.js and upload it again.</p></div>';
} else {
  const firebase = initializeApp(config);
  auth = getAuth(firebase);
  db = getFirestore(firebase);
  onAuthStateChanged(auth, user => {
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
}
