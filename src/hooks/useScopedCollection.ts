import { useCallback, useSyncExternalStore } from 'react';
import { collection, onSnapshot, query, where, type QueryDocumentSnapshot } from 'firebase/firestore';
import { db } from '../firebase';

interface CollectionState<T> {
  data: T[];
  loading: boolean;
  error: string | null;
}

interface CollectionEntry<T> {
  state: CollectionState<T>;
  subscribers: Set<() => void>;
  unsubscribe?: () => void;
}

export function createScopedCollectionHook<T>(
  name: string,
  mapDocument: (doc: QueryDocumentSnapshot, today: Date) => T,
) {
  const pending: CollectionState<T> = { data: [], loading: true, error: null };
  const idle: CollectionState<T> = { data: [], loading: false, error: null };
  const entries = new Map<string, CollectionEntry<T>>();

  return function useScopedCollection(user: { uid?: string; rol?: string } | null) {
    const uid = user?.uid;
    const isAdmin = user?.rol === 'admin';
    const key = uid ? JSON.stringify([uid, isAdmin]) : null;

    const subscribe = useCallback((notify: () => void) => {
      if (!uid || !key) return () => {};

      let entry = entries.get(key);
      if (entry) {
        entry.subscribers.add(notify);
      } else {
        const current: CollectionEntry<T> = { state: pending, subscribers: new Set([notify]) };
        entry = current;
        entries.set(key, current);

        const publish = (state: CollectionState<T>) => {
          current.state = state;
          current.subscribers.forEach(listener => listener());
        };

        const ref = collection(db, name);
        current.unsubscribe = onSnapshot(
          isAdmin ? ref : query(ref, where('propietarioId', '==', uid)),
          snapshot => {
            if (entries.get(key) !== current) return;
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            publish({ data: snapshot.docs.map(doc => mapDocument(doc, today)), loading: false, error: null });
          },
          error => {
            if (entries.get(key) !== current) return;
            console.error(`Error en listener de ${name}:`, error);
            publish({ ...current.state, loading: false, error: error.message || `Error al cargar ${name}` });
          },
        );
      }

      const subscribed = entry;
      return () => {
        subscribed.subscribers.delete(notify);
        if (subscribed.subscribers.size === 0) {
          entries.delete(key);
          subscribed.unsubscribe?.();
        }
      };
    }, [uid, isAdmin, key]);

    const getSnapshot = useCallback(
      () => key ? entries.get(key)?.state ?? pending : idle,
      [key],
    );

    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  };
}
