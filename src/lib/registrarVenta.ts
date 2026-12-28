import {
  collection, doc, increment, runTransaction, serverTimestamp,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { PerfilCuenta } from '../types/cuenta';
import type { VentaInput } from '../types/venta';

export interface AsignacionVenta {
  cuentaId: string;
  perfilNombre: string | null;
  renovacion?: boolean;
}

interface RegistroVenta {
  venta: Pick<VentaInput, 'nombre' | 'propietarioId' | 'pagado' | 'saldoPendiente'> & DocumentData;
  cliente: DocumentData;
  movimiento: DocumentData;
  asignaciones: AsignacionVenta[];
}

export class InventarioVentaError extends Error {}

export function crearIdVenta(propietarioId: string) {
  return `venta_${propietarioId}_${doc(collection(db, 'ventas')).id}`;
}

export async function registrarVenta(id: string, registro: RegistroVenta) {
  const { venta, cliente, movimiento, asignaciones } = registro;
  const ventaRef = doc(db, 'ventas', id);
  const clienteRef = doc(db, 'clientes', `${venta.propietarioId}_${venta.nombre}`);
  const movimientoRef = doc(db, 'movimientos', id);
  const clienteNombre = venta.nombre.trim();
  const fechaAsignacion = new Date().toISOString().split('T')[0];
  const porCuenta = new Map<string, AsignacionVenta[]>();
  for (const asignacion of asignaciones) {
    const { cuentaId } = asignacion;
    const perfiles = porCuenta.get(cuentaId) ?? [];
    perfiles.push(asignacion);
    porCuenta.set(cuentaId, perfiles);
  }

  await runTransaction(db, async transaction => {
    if ((await transaction.get(ventaRef)).exists()) return;

    const cambios = await Promise.all([...porCuenta].map(async ([cuentaId, asignacionesCuenta]) => {
      const seleccion = asignacionesCuenta.map(asignacion => asignacion.perfilNombre);
      const renovacion = asignacionesCuenta[0].renovacion === true;
      const ref = doc(db, 'cuentas', cuentaId);
      const cuenta = (await transaction.get(ref)).data();
      if (!cuenta || cuenta.propietarioId !== venta.propietarioId || cuenta.estado === 'expirada') {
        throw new InventarioVentaError('La cuenta seleccionada ya no está disponible.');
      }

      const perfiles: PerfilCuenta[] = Array.isArray(cuenta.perfiles) ? [...cuenta.perfiles] : [];
      const asignar = (perfil: PerfilCuenta): PerfilCuenta => {
        if (perfil.estado !== 'disponible' && !(renovacion && perfil.estado === 'asignado' && perfil.clienteNombre?.trim() === clienteNombre)) {
          throw new InventarioVentaError(`El perfil "${perfil.nombre}" ya no está disponible.`);
        }
        return { ...perfil, estado: 'asignado', clienteNombre, fechaAsignacion };
      };

      if (new Set(seleccion).size !== seleccion.length || (seleccion.includes(null) && seleccion.length > 1)) {
        throw new InventarioVentaError('Una cuenta completa o un mismo perfil no se puede seleccionar dos veces en el combo.');
      }

      if (seleccion[0] === null) {
        if (cuenta.tipoVenta === 'perfiles') {
          throw new InventarioVentaError('Seleccioná un perfil para esta cuenta.');
        }
        if (cuenta.estado !== 'disponible') {
          // Las cuentas completas antiguas sólo identifican al cliente en sus perfiles.
          const esRenovacion = renovacion && (cuenta.clienteNombre === clienteNombre ||
            (!cuenta.clienteNombre && perfiles.some(
              perfil => perfil.estado === 'asignado' && perfil.clienteNombre?.trim() === clienteNombre,
            )));
          if (!esRenovacion) throw new InventarioVentaError('La cuenta completa ya está asignada.');
        }
        return {
          ref,
          data: { perfiles: perfiles.map(asignar), estado: 'asignada', clienteNombre, updatedAt: serverTimestamp() },
        };
      }

      if (cuenta.tipoVenta === 'completa') {
        throw new InventarioVentaError('Esta cuenta sólo se puede asignar completa.');
      }
      for (const nombre of seleccion) {
        const indice = perfiles.findIndex(perfil => perfil.nombre === nombre);
        if (indice === -1) throw new InventarioVentaError(`El perfil "${nombre}" ya no existe en la cuenta.`);
        perfiles[indice] = asignar(perfiles[indice]);
      }
      return {
        ref,
        data: {
          perfiles,
          estado: perfiles.some(perfil => perfil.estado === 'disponible') ? 'disponible' : 'asignada',
          updatedAt: serverTimestamp(),
        },
      };
    }));

    for (const { ref, data } of cambios) transaction.update(ref, data);
    transaction.set(ventaRef, venta);
    transaction.set(clienteRef, {
      ...cliente,
      ...(venta.pagado ? {} : { saldoPendiente: increment(venta.saldoPendiente) }),
    }, { merge: true });
    transaction.set(movimientoRef, movimiento);
  });
}
