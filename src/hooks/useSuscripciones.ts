import { useCallback, useSyncExternalStore } from 'react';
import { db } from '../firebase';
import { collection, query, where, doc, updateDoc, getDocsFromServer, onSnapshot, runTransaction, serverTimestamp, type QuerySnapshot, type DocumentData, type Transaction } from 'firebase/firestore';
import type { UseSuscripcionesReturn } from '../types/hooks';
import type { Suscripcion, CreateSuscripcionInput, UpdateSuscripcionInput } from '../types/suscripcion';

type Snapshot = Pick<UseSuscripcionesReturn, 'suscripciones' | 'loading' | 'error'>;
type Listener = {
  snapshot: Snapshot;
  subscribers: Set<() => void>;
  unsubscribe?: () => void;
};

const EMPTY: Snapshot = { suscripciones: [], loading: false, error: null };
const LOADING: Snapshot = { ...EMPTY, loading: true };
const listeners = new Map<string, Listener>();

function subscribeToScope(scope: string, uid: string, isAdmin: boolean, notify: () => void) {
  const existing = listeners.get(scope);
  const listener: Listener = existing ?? { snapshot: LOADING, subscribers: new Set() };
  listener.subscribers.add(notify);

  if (!existing) {
    listeners.set(scope, listener);
    const update = (snapshot: Snapshot) => {
      if (listeners.get(scope) !== listener) return;
      listener.snapshot = snapshot;
      listener.subscribers.forEach((subscriber) => subscriber());
    };
    const source = collection(db, 'suscripciones');
    const subscriptionQuery = isAdmin ? source : query(source, where('usuarioId', '==', uid));

    listener.unsubscribe = onSnapshot(
      subscriptionQuery,
      (snapshot: QuerySnapshot<DocumentData>) => {
        update({
          suscripciones: snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id })) as Suscripcion[],
          loading: false,
          error: null,
        });
      },
      (error: Error) => {
        update({ ...EMPTY, error: error.message || 'Error al cargar suscripciones' });
      },
    );
  }

  return () => {
    listener.subscribers.delete(notify);
    if (listener.subscribers.size === 0) {
      listeners.delete(scope);
      listener.unsubscribe?.();
    }
  };
}

async function reservarSuscripcionActiva(
  transaction: Transaction,
  usuarioId: string,
  suscripcionId: string | null,
): Promise<void> {
  const activaRef = doc(db, 'suscripcionesActivas', usuarioId);
  // Leer antes de consultar: un cambio en el puntero obliga a repetir la consulta.
  await transaction.get(activaRef);
  const activas = await getDocsFromServer(query(
    collection(db, 'suscripciones'),
    where('usuarioId', '==', usuarioId),
    where('estado', '==', 'activa'),
  ));

  if (!activas.empty) {
    throw new Error('El usuario ya tiene una suscripción activa');
  }

  if (suscripcionId !== null) {
    transaction.set(activaRef, { suscripcionId });
  }
}

export async function crearSuscripcion(data: CreateSuscripcionInput): Promise<string> {
  const docRef = doc(collection(db, 'suscripciones'));
  await runTransaction(db, async (transaction) => {
    await reservarSuscripcionActiva(
      transaction,
      data.usuarioId,
      data.estado === 'activa' ? docRef.id : null,
    );
    transaction.set(docRef, {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  return docRef.id;
}

export async function actualizarSuscripcion(id: string, data: UpdateSuscripcionInput): Promise<void> {
  const docRef = doc(db, 'suscripciones', id);
  const changes = { ...data, updatedAt: serverTimestamp() };
  if (data.estado !== 'activa') {
    await updateDoc(docRef, changes);
    return;
  }

  await runTransaction(db, async (transaction) => {
    const subscription = await transaction.get(docRef);
    if (!subscription.exists()) {
      throw new Error('No se encontró la suscripción');
    }
    const { usuarioId, estado } = subscription.data();
    if (estado !== 'activa') {
      await reservarSuscripcionActiva(transaction, usuarioId, id);
    }
    transaction.update(docRef, changes);
  });
}

export async function marcarPagada(id: string): Promise<void> {
  await updateDoc(doc(db, 'suscripciones', id), {
    pagoEstado: 'pagado',
    updatedAt: serverTimestamp(),
  });
}

export default function useSuscripciones(user: { uid?: string; rol?: string } | null): Snapshot {
  const uid = user?.uid;
  const isAdmin = user?.rol === 'admin';
  const scope = `${isAdmin ? 'admin' : 'usuario'}:${uid}`;
  const subscribe = useCallback(
    (notify: () => void) => uid ? subscribeToScope(scope, uid, isAdmin, notify) : () => {},
    [scope, uid, isAdmin],
  );
  const getSnapshot = useCallback(
    () => uid ? listeners.get(scope)?.snapshot ?? LOADING : EMPTY,
    [scope, uid],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}
