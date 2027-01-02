// Settings for Munib Chat. The Firebase values are not secret; the Firestore rules protect the data.
export default {
  apiKey: "AIzaSyDlTpOnH3zsNS_ZfZWKbaH_wMkrYEj4MDo",
  authDomain: "munibchat.firebaseapp.com",
  projectId: "munibchat",
  appId: "1:819460763356:web:d976968797e7b7e00c0e19",
  messagingSenderId: "819460763356",

  // For notifications (see UPDATE.md):
  vapidKey: "BBSEcUyITKb42lrakxd0C0AkkqbQ5vMS2fHZrCUGRAj9up2Em6_YIBEmJaXGsuNhW13K3TfFeXs3QTOyhZF0-ck",   // Firebase -> Project settings -> Cloud Messaging -> Web Push certificates
  pushUrl: "https://script.google.com/macros/s/AKfycbwNCm2X6qI2_feu3mmaY3PS8GtdPz9NQCa56hr0zgCJr7UiYs52OznoLs_QyQkFSClfhg/exec",    // your Apps Script link ending in /exec

  // Optional relay server, only if calls do not connect on some networks:
  turn: []        // e.g. [{ urls: "turn:host:3478", username: "name", credential: "password" }]
};
