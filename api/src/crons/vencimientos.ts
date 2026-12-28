/**
 * Cron de vencimientos ejecutado por GitHub Actions, con los IDs diarios históricos.
 */

import { randomUUID } from 'node:crypto';
import admin from 'firebase-admin'; // default import: el namespace `import *` NO expone firestore/apps en ESM (runtime)
import { APP_URL } from '../config.js';
import { limpiarPerfilesVencidos } from '../desasignar.js';
import { getDb } from '../firebase.js';
import * as telegram from '../telegram.js';

const db = getDb();
// Mayor que el timeout de 60 minutos del job, menor que el intervalo entre ejecuciones.
const CLAIM_MS = 65 * 60 * 1000;

async function registrarYEnviar(
  id: string,
  notificacion: admin.firestore.DocumentData,
  enviar: () => Promise<boolean>
): Promise<{ creada: boolean; enviada: boolean }> {
  const ref = db.collection('notificaciones').doc(id);
  const token = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    const entrega = doc.data()?.entregaTelegram;
    // Los documentos legacy no registran el resultado del envío. No reenviarlos.
    const ahora = Date.now();
    if (doc.exists && (!entrega || entrega.estado === 'enviada' || entrega.reservadaHasta > ahora)) {
      return null;
    }

    const entregaTelegram = { estado: 'pendiente', token, reservadaHasta: ahora + CLAIM_MS };
    if (doc.exists) {
      tx.update(ref, { entregaTelegram });
    } else {
      tx.set(ref, { ...notificacion, entregaTelegram });
    }
    return { creada: !doc.exists };
  });
  if (!claim) return { creada: false, enviada: false };

  let enviada = false;
  try {
    enviada = await enviar();
  } catch (err) {
    console.error(`Error enviando Telegram para ${id}:`, err);
  }

  // Nunca ejecutar el envío externo dentro de la transacción: Firestore puede repetirla.
  await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    if (doc.data()?.entregaTelegram?.token !== token) return;
    tx.update(ref, {
      entregaTelegram: { estado: enviada ? 'enviada' : 'pendiente' },
    });
  });
  return { creada: claim.creada, enviada };
}

export interface ResultadoVencimientos {
  notificacionesCreadas: number;
  telegramEnviados: number;
  morasNotificadas: number;
  autoExpiradas: number;
  perfilesLiberados: number;
}

export async function generarNotificacionesVencimientos(): Promise<ResultadoVencimientos> {
  console.log('🔔 Iniciando generación de notificaciones de vencimientos...');

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);

  // Rango de vencimiento: clientes que vencen en 1 a 3 días
  const manana = new Date(hoy);
  manana.setDate(hoy.getDate() + 1);
  const dentroDe3Dias = new Date(hoy);
  dentroDe3Dias.setDate(hoy.getDate() + 3);

  // fechaVencimiento se almacena como string YYYY-MM-DD (orden lexicográfico = cronológico)
  const mananaStr = manana.toISOString().split('T')[0];
  const dentroDe3DiasStr = dentroDe3Dias.toISOString().split('T')[0];

  // ── Query 1: Clientes próximos a vencer ──
  const vencimientoSnapshot = await db
    .collection('clientes')
    .where('fechaVencimiento', '>=', mananaStr)
    .where('fechaVencimiento', '<=', dentroDe3DiasStr)
    .get();

  // ── Query 2: Clientes con saldo pendiente (mora) ──
  const moraSnapshot = await db.collection('clientes').where('saldoPendiente', '>', 0).get();

  let notificacionesCreadas = 0;
  let telegramEnviados = 0;
  let morasNotificadas = 0;

  // Procesar vencimientos
  for (const clienteDoc of vencimientoSnapshot.docs) {
    const cliente = clienteDoc.data() as admin.firestore.DocumentData;

    if (cliente.fechaVencimiento) {
      const fechaVencimiento = new Date(cliente.fechaVencimiento);
      fechaVencimiento.setHours(0, 0, 0, 0);

      const diffTime = fechaVencimiento.getTime() - hoy.getTime();
      const diasRestantes = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diasRestantes >= 1 && diasRestantes <= 3) {
        const hoyStr = hoy.toISOString().split('T')[0];
        const notificacionId = `${cliente.propietarioId}_${clienteDoc.id}_${hoyStr}`;

        const notificacion = {
          clienteId: clienteDoc.id,
          nombreCliente: cliente.nombre || '',
          plataforma: cliente.plataforma || '',
          diasRestantes,
          fechaVencimiento: cliente.fechaVencimiento,
          propietarioId: cliente.propietarioId,
          usuarioEmail: cliente.usuarioEmail || '',
          fechaGenerada: admin.firestore.FieldValue.serverTimestamp(),
          leida: false,
        };
        const { creada, enviada } = await registrarYEnviar(notificacionId, notificacion, () =>
          telegram.enviarNotificacionVencimiento(
            {
              ...notificacion,
              telefono: cliente.telefono || '',
              correo: cliente.correo || '',
              perfilAsignado: cliente.perfilAsignado || '',
              pantallas: cliente.pantallas || 1,
              saldoPendiente: Number(cliente.saldoPendiente) || 0,
              esMayorista: Boolean(cliente.esMayorista),
            },
            { appUrl: APP_URL() }
          )
        );
        if (creada) notificacionesCreadas++;
        if (enviada) telegramEnviados++;
      }
    }
  }

  // ── Procesar mora (saldo pendiente) ──
  for (const clienteDoc of moraSnapshot.docs) {
    const cliente = clienteDoc.data() as admin.firestore.DocumentData;

    if (cliente.saldoPendiente > 0) {
      const hoyStr = hoy.toISOString().split('T')[0];
      const notifId = `mora_${clienteDoc.id}_${hoyStr}`;
      const { enviada } = await registrarYEnviar(notifId, {
        clienteId: clienteDoc.id,
        nombreCliente: cliente.nombre || '',
        tipo: 'mora',
        saldoPendiente: cliente.saldoPendiente,
        propietarioId: cliente.propietarioId,
        fechaGenerada: admin.firestore.FieldValue.serverTimestamp(),
      }, () => telegram.enviarNotificacionMora({ id: clienteDoc.id, ...cliente }, { appUrl: APP_URL() }));
      if (enviada) morasNotificadas++;
    }
  }

  // ── Procesar suscripciones próximas a vencer ──
  const suscripcionesSnapshot = await db.collection('suscripciones').where('estado', '==', 'activa').get();

  let autoExpiradas = 0;

  for (const susDoc of suscripcionesSnapshot.docs) {
    const sus = susDoc.data() as admin.firestore.DocumentData;
    const fechaFin = (sus.fechaFin as unknown as { toDate(): Date }).toDate();
    fechaFin.setHours(0, 0, 0, 0);

    const diffTime = fechaFin.getTime() - hoy.getTime();
    const diasRestantes = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    // ⏰ Si ya venció → marcar como expirada automáticamente
    if (diasRestantes < 0) {
      await susDoc.ref.update({ estado: 'expirada' });
      autoExpiradas++;
      continue; // saltamos notificación, ya está expirada
    }

    if (diasRestantes >= 0 && diasRestantes <= 3) {
      const hoyStr = hoy.toISOString().split('T')[0];
      const notifId = `sub_${susDoc.id}_${hoyStr}`;

      const { creada, enviada } = await registrarYEnviar(notifId, {
        suscripcionId: susDoc.id,
        usuarioNombre: sus.usuarioNombre || '',
        planNombre: sus.planNombre || '',
        diasRestantes,
        fechaFin: sus.fechaFin,
        fechaGenerada: admin.firestore.FieldValue.serverTimestamp(),
        leida: false,
      }, () =>
        telegram.enviarNotificacionSuscripcion(
          {
            usuarioNombre: sus.usuarioNombre || '',
            planNombre: sus.planNombre || '',
            diasRestantes,
            fechaFin: sus.fechaFin as unknown as { toDate(): Date },
            estado: sus.estado || 'activa',
          },
          { appUrl: APP_URL() }
        )
      );
      if (creada) notificacionesCreadas++;
      if (enviada) telegramEnviados++;
    }
  }

  // ── Procesar cuentas próximas a vencer ──
  const cuentasSnapshot = await db.collection('cuentas').get();

  for (const cuentaDoc of cuentasSnapshot.docs) {
    const cuenta = cuentaDoc.data() as admin.firestore.DocumentData;
    const fechaVencimiento = cuenta.fechaVencimiento as string | undefined;

    if (!fechaVencimiento || cuenta.estado === 'expirada') continue;

    const venc = new Date(fechaVencimiento + 'T00:00:00');
    const diffTime = venc.getTime() - hoy.getTime();
    const diasRestantes = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diasRestantes >= 0 && diasRestantes <= 3) {
      const hoyStr = hoy.toISOString().split('T')[0];
      const notifId = `cuenta_${cuentaDoc.id}_${hoyStr}`;

      const { creada, enviada } = await registrarYEnviar(notifId, {
        cuentaId: cuentaDoc.id,
        proveedor: cuenta.proveedor || '',
        correoCuenta: cuenta.correoCuenta || '',
        diasRestantes,
        fechaVencimiento,
        propietarioId: cuenta.propietarioId,
        fechaGenerada: admin.firestore.FieldValue.serverTimestamp(),
        leida: false,
      }, () =>
        telegram.enviarNotificacionCuentaVencimiento(
          {
            proveedor: cuenta.proveedor || '',
            correoCuenta: cuenta.correoCuenta || '',
            diasRestantes,
            fechaVencimiento,
            propietarioId: cuenta.propietarioId,
          },
          { appUrl: APP_URL() }
        )
      );
      if (creada) notificacionesCreadas++;
      if (enviada) telegramEnviados++;
    }
  }

  // ── Auto-cleanup: liberar perfiles de clientes vencidos (1 día de gracia / fechaVencimiento < hoy) ──
  const perfilesLiberados = await limpiarPerfilesVencidos(0);
  if (perfilesLiberados > 0) {
    console.log(`${perfilesLiberados} perfil(es) liberado(s) automáticamente`);
  }

  const resumen = {
    notificacionesCreadas,
    telegramEnviados,
    morasNotificadas,
    autoExpiradas,
    perfilesLiberados,
  };
  console.log(
    `${notificacionesCreadas} notifs Firestore, ${telegramEnviados} Telegram vencimientos, ${morasNotificadas} Telegram moras, ${autoExpiradas} suscripciones auto-expiradas, ${perfilesLiberados} perfiles liberados`
  );
  return resumen;
}
