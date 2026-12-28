/**
 * Desasignación manual y limpieza automática de perfiles vencidos.
 */
import admin from 'firebase-admin';
import { APIError } from './errors.js';
import { desplazarFechaCalendario, fechaCalendarioBogota } from './fechasVencimiento.js';
import { getDb } from './firebase.js';

const db = getDb();

interface Perfil {
  nombre: string;
  estado: string;
  clienteNombre?: string;
  fechaAsignacion?: string;
}

export function esIdDocumento(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('/') &&
    value !== '.' && value !== '..' && !/^__.*__$/.test(value) &&
    Buffer.byteLength(value, 'utf8') <= 1500;
}

async function liberarAsignacion(
  clienteRef: FirebaseFirestore.DocumentReference,
  cuentaId: string,
  perfilNombre: string,
  propietarioId: string,
  fechaLimite?: string,
): Promise<boolean> {
  const cuentaRef = db.collection('cuentas').doc(cuentaId);
  return db.runTransaction(async (tx) => {
    const cuenta = (await tx.get(cuentaRef)).data();
    if (cuenta && cuenta.propietarioId !== propietarioId) {
      throw new APIError('permission-denied', 'No tienes permisos sobre esta cuenta');
    }
    if (!cuenta && fechaLimite === undefined) {
      throw new APIError('not-found', 'La cuenta no existe');
    }

    const cliente = (await tx.get(clienteRef)).data();
    if (!cliente) {
      throw new APIError('not-found', 'El cliente no existe');
    }
    if (cliente.propietarioId !== propietarioId) {
      throw new APIError('permission-denied', 'No tienes permisos sobre este cliente');
    }
    if (fechaLimite !== undefined &&
        (typeof cliente.fechaVencimiento !== 'string' || cliente.fechaVencimiento >= fechaLimite)) {
      return false;
    }
    if (cliente.cuentaId !== cuentaId || cliente.perfilAsignado !== perfilNombre) {
      throw new APIError('failed-precondition', 'El cliente no tiene esta asignación');
    }

    const perfiles: Perfil[] = Array.isArray(cuenta?.perfiles) ? cuenta.perfiles : [];
    const [perfil, duplicado] = perfiles.filter((p) => p?.nombre === perfilNombre);
    if (duplicado) {
      throw new APIError('failed-precondition', 'El nombre del perfil no es único');
    }

    if (fechaLimite === undefined) {
      if (!perfil) {
        throw new APIError('not-found', 'El perfil no existe');
      }
      if (perfil.estado === 'disponible') {
        return false;
      }
    }

    if (perfil && perfil.estado !== 'disponible') {
      // Los perfiles guardan el nombre, no el ID. Si se renombró al cliente,
      // el ID histórico basado en el nombre original se conserva.
      const coincideNombre = typeof perfil.clienteNombre === 'string' && perfil.clienteNombre.trim() !== '' &&
        (perfil.clienteNombre === cliente.nombre || clienteRef.id === `${propietarioId}_${perfil.clienteNombre}`);
      if (perfil.estado !== 'asignado' || !coincideNombre) {
        throw new APIError('failed-precondition', 'El perfil no está asignado a este cliente');
      }
      // Firestore no permite FieldValue.delete() dentro de un array.
      const { clienteNombre: _clienteNombre, fechaAsignacion: _fechaAsignacion, ...resto } = perfil;
      tx.update(cuentaRef, {
        perfiles: perfiles.map((p) => p === perfil ? { ...resto, estado: 'disponible' } : p),
        estado: 'disponible',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }

    // El cron también elimina vínculos huérfanos del cliente cuando la cuenta
    // o el perfil ya no existen, o cuando el perfil ya fue liberado.
    tx.update(clienteRef, {
      cuentaId: admin.firestore.FieldValue.delete(),
      perfilAsignado: admin.firestore.FieldValue.delete(),
    });
    return true;
  });
}

export async function desasignarPerfil(
  clienteId: string,
  cuentaId: string,
  perfilNombre: string,
  propietarioId: string,
): Promise<void> {
  await liberarAsignacion(db.collection('clientes').doc(clienteId), cuentaId, perfilNombre, propietarioId);
}

/**
 * Libera perfiles de clientes con fechaVencimiento anterior a hoy menos los días de gracia.
 */
export async function limpiarPerfilesVencidos(
  diasGracia: number = 0,
  hoy: string = fechaCalendarioBogota(new Date())
): Promise<number> {
  const fechaLimiteStr = desplazarFechaCalendario(hoy, -diasGracia);

  const vencidosSnapshot = await db.collection('clientes')
    .where('fechaVencimiento', '<', fechaLimiteStr)
    .get();

  let liberados = 0;
  for (const doc of vencidosSnapshot.docs) {
    const { cuentaId, perfilAsignado, propietarioId } = doc.data();
    if (!esIdDocumento(cuentaId) || typeof perfilAsignado !== 'string' || !perfilAsignado.trim() ||
        typeof propietarioId !== 'string' || !propietarioId.trim()) {
      continue;
    }
    try {
      if (await liberarAsignacion(doc.ref, cuentaId, perfilAsignado, propietarioId, fechaLimiteStr)) {
        liberados++;
      }
    } catch (error) {
      if (!(error instanceof APIError)) throw error;
    }
  }

  console.log(`limpiarPerfilesVencidos: ${liberados} liberados, ${vencidosSnapshot.size - liberados} omitidos`);
  return liberados;
}
