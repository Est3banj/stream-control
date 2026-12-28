import { db } from '../firebase';
import {
  collection,
  addDoc,
  updateDoc,
  doc,
  getDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { callFunction } from '../lib/apiClient';
import { createScopedCollectionHook } from './useScopedCollection';
import type { Cuenta, CreateCuentaInput, UpdateCuentaInput } from '../types/cuenta';

const useCuentasCollection = createScopedCollectionHook('cuentas', (doc, today) => {
  const cuenta = { id: doc.id, ...doc.data() } as Cuenta;
  cuenta.diasRestantes = cuenta.fechaVencimiento
    ? Math.ceil((new Date(`${cuenta.fechaVencimiento}T00:00:00`).getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
    : null;
  return cuenta;
});

export async function crearCuenta(data: CreateCuentaInput, contrasena?: string): Promise<string> {
  const cuentaRef = await addDoc(collection(db, 'cuentas'), {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  // Guardar credenciales via Cloud Function (solo Admin SDK escribe en cuentas_secretos)
  if (contrasena) {
    try {
      await callFunction('guardarCredenciales', {
        cuentaId: cuentaRef.id,
        correo: data.correoCuenta,
        contrasena,
      });
    } catch (err) {
      // Si la CF no está deployada aún, no fallamos la creación
      // El usuario puede configurar las credenciales después desde el panel
      console.warn('No se pudieron guardar las credenciales (CF no deployada?):', err);
    }
  }

  return cuentaRef.id;
}

export async function actualizarCuenta(id: string, data: UpdateCuentaInput): Promise<void> {
  await updateDoc(doc(db, 'cuentas', id), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

export async function asignarPerfil(
  cuentaId: string,
  idx: number,
  clienteNombre: string,
  propietarioId: string,
): Promise<void> {
  const hoy = new Date().toISOString().split('T')[0];
  const cuentaRef = doc(db, 'cuentas', cuentaId);

  // Leer documento actual para modificar el array en JS
  const snap = await getDoc(cuentaRef);
  if (!snap.exists()) throw new Error('La cuenta no existe');

  const perfiles = snap.data().perfiles;
  if (!Array.isArray(perfiles)) throw new Error('perfiles no es un array');
  if (idx < 0 || idx >= perfiles.length) throw new Error(`Índice ${idx} fuera de rango (array de ${perfiles.length})`);

  // Clonar y modificar el perfil específico
  perfiles[idx] = {
    ...perfiles[idx],
    estado: 'asignado',
    clienteNombre: clienteNombre,
    fechaAsignacion: hoy,
  };

  // Si ya no quedan perfiles disponibles, la cuenta pasa a 'asignada'
  const quedanDisponibles = perfiles.some(p => p.estado === 'disponible');

  await updateDoc(cuentaRef, {
    perfiles,
    ...(quedanDisponibles ? {} : { estado: 'asignada' as const }),
    updatedAt: serverTimestamp(),
  });

  // También actualizar el Cliente con cuentaId y perfil asignado
  try {
    const clienteRef = doc(db, 'clientes', `${propietarioId}_${clienteNombre}`);
    const clienteSnap = await getDoc(clienteRef);
    if (clienteSnap.exists()) {
      await updateDoc(clienteRef, {
        cuentaId,
        perfilAsignado: perfiles[idx].nombre,
      });
    }
  } catch (err) {
    // Si falla (cliente no encontrado, reglas, etc.), no bloquear la asignación
    console.warn('No se pudo actualizar el cliente con cuentaId:', err);
  }
}

export default function useCuentas(user: { uid?: string; rol?: string } | null): { cuentas: Cuenta[]; loading: boolean; error: string | null } {
  const { data: cuentas, loading, error } = useCuentasCollection(user);
  return { cuentas, loading, error };
}
