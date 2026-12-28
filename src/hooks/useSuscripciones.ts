import { useCallback, useSyncExternalStore } from 'react';
import { db } from '../firebase';
import { collection, query, where, addDoc, doc, updateDoc, getDocs, onSnapshot, serverTimestamp, type QuerySnapshot, type DocumentData } from 'firebase/firestore';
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

export async function crearSuscripcion(data: CreateSuscripcionInput): Promise<string> {
  const duplicateQuery = query(
    collection(db, 'suscripciones'),
    where('usuarioId', '==', data.usuarioId),
    where('estado', '==', 'activa'),
  );
  const duplicateSnapshot = await getDocs(duplicateQuery);

  if (!duplicateSnapshot.empty) {
    throw new Error('El usuario ya tiene una suscripción activa');
  }

  const docRef = await addDoc(collection(db, 'suscripciones'), {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  return docRef.id;
}

export async function actualizarSuscripcion(id: string, data: UpdateSuscripcionInput): Promise<void> {
  await updateDoc(doc(db, 'suscripciones', id), {
    ...data,
    updatedAt: serverTimestamp(),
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
