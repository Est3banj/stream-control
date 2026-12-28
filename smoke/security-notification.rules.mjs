import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';

const projectId = 'demo-security-notifications';
const emulator = process.env.FIRESTORE_EMULATOR_HOST?.match(/^(127\.0\.0\.1|localhost):(\d+)$/);
assert.ok(emulator, 'Run with a local Firestore emulator (see functions/README.md)');

const apps = [];
function client(mockUserToken) {
  const app = initializeApp({ projectId }, randomUUID());
  apps.push(app);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, emulator[1], Number(emulator[2]), { mockUserToken });
  return db;
}
after(() => Promise.all(apps.map(deleteApp)));

const ownerUid = 'notification-user';
const owner = client({ sub: ownerUid });
const anonymous = client(undefined);
const admin = client({ sub: 'admin', role: 'admin' });
const legacy = 'notificacionesEmail';
const v2 = 'notificacionesEmailV2';
const payload = { uid: ownerUid, tipo: 'password_changed', fecha: '2026-12-28T00:00:00Z' };
const ref = (db, collection) => doc(db, collection, randomUUID());
const denied = (operation) => assert.rejects(operation, { code: 'permission-denied' });

test('V2 permits owners to create both security event types', async () => {
  await setDoc(ref(owner, v2), payload);
  await setDoc(ref(owner, v2), { ...payload, tipo: 'email_changed' });
});

test('V2 rejects anonymous writes, forged UIDs, invalid events and extra fields', async () => {
  await denied(setDoc(ref(anonymous, v2), payload));
  for (const override of [
    { uid: 'other' }, { tipo: 'other' }, { fecha: 0 },
    { nombre: 'Usuario' }, { nuevoCorreo: 'other@example.com' },
    { correo: 'other@example.com' }, { procesadoEnviado: true },
  ]) {
    await denied(setDoc(ref(owner, v2), { ...payload, ...override }));
  }
  await denied(setDoc(ref(owner, v2), { uid: payload.uid, tipo: payload.tipo }));
});

test('V2 denies client reads, updates and deletes, including with an admin claim', async () => {
  const notification = ref(owner, v2);
  await setDoc(notification, payload);
  for (const db of [owner, admin]) {
    const sameDoc = doc(db, v2, notification.id);
    await denied(getDocFromServer(sameDoc));
    await denied(updateDoc(sameDoc, { procesadoEnviado: true }));
    await denied(deleteDoc(sameDoc));
  }
});

test('legacy creates follow the rollout phase and never allow forged UIDs or claims', async () => {
  const notification = ref(owner, legacy);
  const create = setDoc(notification, { ...payload, nombre: 'Usuario', nuevoCorreo: 'new@example.com' });
  if (process.env.EXPECT_LEGACY_CREATE === '0') {
    await denied(create);
  } else {
    await create;
    assert.ok((await getDocFromServer(doc(admin, legacy, notification.id))).exists());
    await denied(getDocFromServer(notification));
    await denied(updateDoc(notification, { procesadoEnviado: true }));
    await denied(deleteDoc(notification));
  }
  await denied(setDoc(ref(owner, legacy), { ...payload, uid: 'other' }));
  await denied(setDoc(ref(owner, legacy), { ...payload, procesadoEnviado: true }));
});
