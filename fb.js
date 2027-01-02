// Firebase in one place.
export { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
export { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendEmailVerification,
  sendPasswordResetEmail, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
export { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, getDocs, setDoc, updateDoc,
  addDoc, deleteDoc, writeBatch, collection, query, where, orderBy, limit, onSnapshot, serverTimestamp, arrayUnion, arrayRemove }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
