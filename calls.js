// Voice and video calls (WebRTC). Each phone connects directly to every other phone, so groups are limited to 4.
import * as F from './fb.js';
import config from './config.js';

export const MAX_IN_CALL = 4;
const box = document.getElementById('call');
let ctx, call = null, ringing = null, ringTimer, audio;
const ignored = new Set();

const ice = () => ({ iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, ...(config.turn || [])] });
const rand = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
export const isLive = chat => !!chat?.call?.id && Date.now() - (chat.call.ping?.toMillis?.() || 0) < 120000;
export const inCall = () => !!call;

export function initCalls(context) { ctx = context; }

/* ---------- ringing ---------- */
export function watchCalls(chats) {
  if (ringing && !isLive(chats.find(c => c.id === ringing))) stopRing();
  if (call || ringing) return;
  const chat = chats.find(c => isLive(c) && c.call.by !== ctx.me().uid && !ignored.has(c.call.id));
  if (chat) ring(chat);
}
function beep() {
  navigator.vibrate?.([400, 200, 400]);
  try {
    audio ||= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 660; g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + 0.5);
  } catch { /* sound is optional */ }
}
function ring(chat) {
  ringing = chat.id;
  box.innerHTML = `<div class="ring"><h2></h2><p>Incoming ${chat.call.video ? 'video' : 'voice'} call</p></div>
    <div class="controls"><button class="danger" id="no" aria-label="Decline">✖</button><button class="go" id="yes" aria-label="Answer">📞</button></div>`;
  box.querySelector('h2').textContent = ctx.title(chat);
  box.hidden = false;
  box.querySelector('#no').onclick = () => { ignored.add(chat.call.id); stopRing(); };
  box.querySelector('#yes').onclick = () => { stopRing(); startCall(chat, chat.call.video); };
  beep();
  ringTimer = setInterval(() => (isLive(chat) ? beep() : stopRing()), 2000);
}
function stopRing() {
  clearInterval(ringTimer);
  ringing = null;
  if (!call) box.hidden = true;
}

/* ---------- joining ---------- */
export async function startCall(chat, video) {
  if (call) return;
  const { db } = ctx, me = ctx.me();
  const live = isLive(chat);
  if (live) video = chat.call.video;
  const id = live ? chat.call.id : rand();
  call = { chat: chat.id, id, video, session: rand(), peers: new Map(), stops: [], group: !!chat.group };
  const mine = call;
  try {
    mine.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true },
      video: video ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false });
    if (call !== mine) return mine.stream.getTracks().forEach(t => t.stop());
    const base = ['chats', chat.id, 'calls', id];
    mine.base = base;
    const here = await F.getDocs(F.collection(db, ...base, 'participants'));
    if (live && here.docs.filter(d => d.id !== me.uid).length >= MAX_IN_CALL) throw new Error('This call is full.');
    draw(ctx.title(chat));
    if (!live) {
      await F.updateDoc(F.doc(db, 'chats', chat.id), { call: { id, by: me.uid, video, ping: F.serverTimestamp() } });
      ctx.push(chat.id, 'call');
    }
    await F.setDoc(F.doc(db, ...base, 'participants', me.uid), { session: mine.session, at: F.serverTimestamp() });
    mine.stops.push(F.onSnapshot(F.collection(db, ...base, 'participants'), snap => onPeople(mine, snap), ctx.fail));
    mine.stops.push(F.onSnapshot(F.query(F.collection(db, ...base, 'signals'), F.where('to', '==', me.uid)),
      snap => snap.docs.forEach(d => onSignal(mine, d).catch(ctx.fail)), ctx.fail));
    mine.heart = setInterval(() => F.updateDoc(F.doc(db, 'chats', chat.id), { 'call.ping': F.serverTimestamp() }).catch(() => {}), 20000);
  } catch (e) {
    hangUp();
    ctx.fail(e.name === 'NotAllowedError' ? new Error('Allow the microphone and camera to make calls.') : e);
  }
}

function draw(title) {
  box.innerHTML = `<h2></h2><div id="tiles"></div><div class="controls">
    <button id="mic" aria-label="Mute">🎤</button>${call.video ? '<button id="cam" aria-label="Camera on or off">📷</button><button id="flip" aria-label="Switch camera">🔄</button>' : ''}
    <button class="danger" id="end" aria-label="End call">✖</button></div>`;
  box.querySelector('h2').textContent = title;
  box.hidden = false;
  addTile(ctx.me().uid, call.stream, true);
  box.querySelector('#end').onclick = hangUp;
  box.querySelector('#mic').onclick = e => toggle(call.stream.getAudioTracks()[0], e.currentTarget, '🎤', '🔇');
  box.querySelector('#cam')?.addEventListener('click', e => toggle(call.stream.getVideoTracks()[0], e.currentTarget, '📷', '🚫'));
  box.querySelector('#flip')?.addEventListener('click', () => flip().catch(ctx.fail));
}
function toggle(track, button, on, off) {
  track.enabled = !track.enabled;
  button.textContent = track.enabled ? on : off;
}
async function flip() {
  const old = call.stream.getVideoTracks()[0];
  const facing = old.getSettings().facingMode === 'environment' ? 'user' : 'environment';
  old.stop();
  const track = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } })).getVideoTracks()[0];
  call.stream.removeTrack(old);
  call.stream.addTrack(track);
  call.peers.forEach(p => p.pc.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(track));
  addTile(ctx.me().uid, call.stream, true);
}
async function addTile(uid, stream, self) {
  const tiles = box.querySelector('#tiles');
  if (!tiles) return;
  let tile = tiles.querySelector(`[data-uid="${CSS.escape(uid)}"]`);
  if (!tile) {
    tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.uid = uid;
    tile.innerHTML = '<b>🔊</b><video autoplay playsinline></video><span></span>';
    tiles.appendChild(tile);
  }
  const video = tile.querySelector('video');
  video.muted = self;
  video.srcObject = stream;
  video.play().catch(() => {});
  tile.querySelector('span').textContent = self ? 'You' : await ctx.name(uid);
}

/* ---------- connections ---------- */
function makePeer(mine, uid, session) {
  mine.peers.get(uid)?.pc.close();
  const pc = new RTCPeerConnection(ice());
  const peer = { pc, session };
  mine.peers.set(uid, peer);
  mine.stream.getTracks().forEach(t => pc.addTrack(t, mine.stream));
  pc.ontrack = e => addTile(uid, e.streams[0], false);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') ctx.fail(new Error('A connection failed. This network may need a relay (TURN) server.'));
  };
  return peer;
}
// Wait briefly for network addresses, then send them all in one message.
const gathered = pc => new Promise(done => {
  if (pc.iceGatheringState === 'complete') return done();
  const timer = setTimeout(done, 2500);
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); done(); } });
});
async function sendSignal(mine, to, toSession, pc) {
  await gathered(pc);
  if (call !== mine) return;
  await F.addDoc(F.collection(ctx.db, ...mine.base, 'signals'), { from: ctx.me().uid, to, fromSession: mine.session, toSession,
    type: pc.localDescription.type, sdp: pc.localDescription.sdp });
}
function onPeople(mine, snap) {
  if (call !== mine) return;
  const me = ctx.me().uid, present = new Set();
  snap.docs.forEach(d => {
    if (d.id === me) return;
    present.add(d.id);
    const { session } = d.data();
    if (mine.peers.get(d.id)?.session === session) return;
    const peer = makePeer(mine, d.id, session);
    mine.joined = true;
    // Only one side of each pair makes the offer.
    if (me < d.id) peer.pc.createOffer().then(o => peer.pc.setLocalDescription(o)).then(() => sendSignal(mine, d.id, session, peer.pc)).catch(ctx.fail);
  });
  mine.peers.forEach((peer, uid) => {
    if (present.has(uid)) return;
    peer.pc.close();
    mine.peers.delete(uid);
    box.querySelector(`[data-uid="${CSS.escape(uid)}"]`)?.remove();
  });
  if (mine.joined && !mine.group && !mine.peers.size) hangUp();
}
const handled = new Set();
async function onSignal(mine, d) {
  if (call !== mine || handled.has(d.id)) return;
  handled.add(d.id);
  const s = d.data();
  F.deleteDoc(d.ref).catch(() => {});
  if (s.toSession !== mine.session) return;
  let peer = mine.peers.get(s.from);
  if (s.type === 'offer') {
    if (peer?.session !== s.fromSession) peer = makePeer(mine, s.from, s.fromSession);
    mine.joined = true;
    await peer.pc.setRemoteDescription({ type: 'offer', sdp: s.sdp });
    await peer.pc.setLocalDescription(await peer.pc.createAnswer());
    await sendSignal(mine, s.from, s.fromSession, peer.pc);
  } else if (peer?.session === s.fromSession && peer.pc.signalingState === 'have-local-offer') {
    await peer.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp });
  }
}

export async function hangUp() {
  const mine = call;
  if (!mine) return;
  call = null;
  ignored.add(mine.id);
  box.hidden = true;
  box.innerHTML = '';
  clearInterval(mine.heart);
  mine.stops.forEach(stop => stop());
  mine.peers.forEach(p => p.pc.close());
  mine.stream?.getTracks().forEach(t => t.stop());
  if (!mine.base) return;
  try {
    await F.deleteDoc(F.doc(ctx.db, ...mine.base, 'participants', ctx.me().uid));
    const left = await F.getDocs(F.collection(ctx.db, ...mine.base, 'participants'));
    // The last person out ends the call; in a two-person chat either person ends it.
    if (!left.docs.length || !mine.group) await F.updateDoc(F.doc(ctx.db, 'chats', mine.chat), { call: null });
  } catch { /* the call expires by itself after two minutes */ }
}
window.addEventListener('pagehide', () => hangUp());
