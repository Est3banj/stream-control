/**
 * Cron de vencimientos (AD-2): port del onSchedule original → verifica que
 * crea notifs únicas por día (idempotente), auto-expiraciones, mora y
 * auto-cleanup de perfiles vencidos (+3 días).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, mockFirebaseModule } from './helpers/setupFirebase.js';
import { mockFirebaseAdmin, TimestampFake } from './helpers/firebaseAdminMock.js';

vi.mock('../src/firebase', () => mockFirebaseModule());
vi.mock('firebase-admin', () => mockFirebaseAdmin());

import { generarNotificacionesVencimientos } from '../src/crons/vencimientos.js';
import { limpiarPerfilesVencidos } from '../src/desasignar.js';

// Ya cambió el día en UTC, pero todavía es 31 de diciembre en Bogotá.
const AHORA = new Date('2026-01-01T02:00:00Z');
const HOY = '2025-12-31';
const AYER = '2025-12-30';
const MANANA = '2026-01-01';
const EN_3 = '2026-01-03';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AHORA);
  backend.reset();
  vi.stubEnv('TELEGRAM_TOKEN', undefined);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => 'ok', json: async () => ({ ok: true }) })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('generarNotificacionesVencimientos', () => {
  it('seeding base: notif de vencimiento única por día (idempotente)', async () => {
    backend.seed('clientes', 'cl-1', {
      nombre: 'Ana',
      plataforma: 'Netflix',
      fechaVencimiento: MANANA,
      propietarioId: 'uid-1',
      usuarioEmail: 'ana@example.com',
      telefono: '3000000000',
    });
    // La notif de hoy ya existe → no debe duplicarse
    backend.seed('notificaciones', `uid-1_cl-1_${HOY}`, { clienteId: 'cl-1' });
    backend.seed('notificaciones', `mora_cl-2_${HOY}`, { clienteId: 'cl-2' });
    backend.seed('clientes', 'cl-2', { propietarioId: 'uid-1', saldoPendiente: 100 });
    backend.seed('vinculaciones', 'v-1', { uid: 'uid-1', telegramChatId: 4242 });
    vi.stubEnv('TELEGRAM_TOKEN', '123:tok');

    const res = await generarNotificacionesVencimientos();

    // La de cl-1 NO se crea (existe), mora de cl-2 NO se crea (existe) → 0 creadas
    expect(res.notificacionesCreadas).toBe(0);
    expect(backend.getData('notificaciones', `uid-1_cl-1_${HOY}`)).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('crea notifs de vencimiento, mora, suscripción y cuenta; auto-expira suscripción vencida', async () => {
    backend.seed('clientes', 'cl-nuevo', {
      nombre: 'Bruno',
      plataforma: 'Win',
      fechaVencimiento: EN_3,
      propietarioId: 'uid-2',
      usuarioEmail: 'bruno@example.com',
    });
    backend.seed('clientes', 'cl-mora', {
      nombre: 'Mora',
      saldoPendiente: 25000,
      propietarioId: 'uid-3',
    });
    const fechaFin = new TimestampFake(Date.parse('2026-01-03T04:59:59Z'));
    backend.seed('suscripciones', 's-act', {
      estado: 'activa',
      usuarioNombre: 'Esteban',
      planNombre: 'Enterprise',
      fechaFin,
    });
    backend.seed('suscripciones', 's-exp', {
      estado: 'activa',
      usuarioNombre: 'Perdido',
      planNombre: 'Basico',
      fechaFin: new TimestampFake(Date.parse('2025-12-31T04:59:59Z')),
    });
    backend.seed('cuentas', 'cu-1', {
      proveedor: 'Max',
      correoCuenta: 'max@example.com',
      fechaVencimiento: EN_3,
      propietarioId: 'uid-4',
    });
    // Vinculaciones Telegram de los propietarios (vencimiento/mora/cuenta)
    backend.seed('vinculaciones', 'v-2', { uid: 'uid-2', telegramChatId: 4242 });
    backend.seed('vinculaciones', 'v-3', { uid: 'uid-3', telegramChatId: 4343 });
    backend.seed('vinculaciones', 'v-4', { uid: 'uid-4', telegramChatId: 4444 });
    // Admin con Telegram vinculado (suscripción)
    backend.seed('usuarios', 'u-admin', { rol: 'admin' });
    backend.seed('vinculaciones', 'v-admin', { uid: 'u-admin', telegramChatId: 9999 });

    vi.stubEnv('TELEGRAM_TOKEN', '123:tok');
    const send = vi.mocked(fetch);
    for (let i = 0; i < 4; i++) {
      send.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    }
    const primera = await generarNotificacionesVencimientos();

    expect(primera).toMatchObject({
      notificacionesCreadas: 3, telegramEnviados: 0, morasNotificadas: 0, autoExpiradas: 1,
    });
    const id = `uid-2_cl-nuevo_${HOY}`;
    expect(backend.getData('notificaciones', id)?.entregaTelegram).toEqual({ estado: 'pendiente' });
    await backend.firestore.db.collection('notificaciones').doc(id).update({ leida: true });

    const res = await generarNotificacionesVencimientos();
    expect(res.notificacionesCreadas).toBe(0);
    expect(res.telegramEnviados).toBe(3);
    expect(res.morasNotificadas).toBe(1);
    expect(backend.getData('notificaciones', id)).toMatchObject({
      leida: true, entregaTelegram: { estado: 'enviada' },
    });
    expect(backend.getData('notificaciones', `mora_cl-mora_${HOY}`)).toBeDefined();
    expect(backend.getData('notificaciones', `sub_s-act_${HOY}`)).toMatchObject({
      fechaFin, diasRestantes: 2,
    });
    expect(backend.getData('notificaciones', `cuenta_cu-1_${HOY}`)).toMatchObject({ diasRestantes: 3 });
    expect(backend.getData('notificaciones', id)?.diasRestantes).toBe(3);
    expect(send.mock.calls.some(([, init]) =>
      JSON.parse(String(init?.body)).text.includes('Fecha de fin:</b> 2/1/2026')
    )).toBe(true);
    expect(backend.getData('suscripciones', 's-exp')?.estado).toBe('expirada');
    await generarNotificacionesVencimientos();
    expect(send).toHaveBeenCalledTimes(8);
  });

  it('confirma el documento antes del envío y excluye otro cron concurrente', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', '123:tok');
    backend.seed('clientes', 'cl-1', { propietarioId: 'uid-1', fechaVencimiento: MANANA });
    backend.seed('vinculaciones', 'v-1', { uid: 'uid-1', telegramChatId: 4242 });
    const id = `uid-1_cl-1_${HOY}`;
    vi.mocked(fetch).mockImplementationOnce(async () => {
      expect(backend.getData('notificaciones', id)?.entregaTelegram).toMatchObject({
        estado: 'pendiente', token: expect.any(String),
      });
      const concurrente = await generarNotificacionesVencimientos();
      expect(concurrente).toMatchObject({ notificacionesCreadas: 0, telegramEnviados: 0 });
      return new Response('{"ok":true}');
    });
    expect(await generarNotificacionesVencimientos()).toMatchObject({ telegramEnviados: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('recupera una reserva vencida sin reemplazar la notificación', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', '123:tok');
    backend.seed('clientes', 'cl-1', { propietarioId: 'uid-1', fechaVencimiento: MANANA });
    backend.seed('vinculaciones', 'v-1', { uid: 'uid-1', telegramChatId: 4242 });
    const id = `uid-1_cl-1_${HOY}`;
    backend.seed('notificaciones', id, {
      leida: true,
      entregaTelegram: { estado: 'pendiente', token: 'interrumpida', reservadaHasta: Date.now() - 1 },
    });
    expect(await generarNotificacionesVencimientos()).toMatchObject({
      notificacionesCreadas: 0, telegramEnviados: 1,
    });
    expect(backend.getData('notificaciones', id)).toEqual({
      leida: true, entregaTelegram: { estado: 'enviada' },
    });
  });

  it('no envía si falla la reserva y no reenvía de inmediato si falla la confirmación', async () => {
    vi.stubEnv('TELEGRAM_TOKEN', '123:tok');
    backend.seed('clientes', 'cl-1', { propietarioId: 'uid-1', fechaVencimiento: MANANA });
    backend.seed('vinculaciones', 'v-1', { uid: 'uid-1', telegramChatId: 4242 });
    const transaccion = vi.spyOn(backend.firestore.db, 'runTransaction');
    transaccion.mockRejectedValueOnce(new Error('Reserva no guardada'));
    await expect(generarNotificacionesVencimientos()).rejects.toThrow('Reserva no guardada');
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(fetch).mockImplementationOnce(async () => {
      transaccion.mockRejectedValueOnce(new Error('Confirmación no guardada'));
      return new Response('{"ok":true}');
    });
    await expect(generarNotificacionesVencimientos()).rejects.toThrow('Confirmación no guardada');
    expect(await generarNotificacionesVencimientos()).toMatchObject({
      notificacionesCreadas: 0, telegramEnviados: 0,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cuentas expiradas o sin fechaVencimiento quedan fuera', async () => {
    backend.seed('cuentas', 'cu-exp', {
      proveedor: 'Netflix',
      fechaVencimiento: EN_3,
      estado: 'expirada',
      propietarioId: 'uid-4',
    });
    backend.seed('cuentas', 'cu-sin', { proveedor: 'Netflix', propietarioId: 'uid-4' });

    const res = await generarNotificacionesVencimientos();

    expect(res.notificacionesCreadas).toBe(0);
    expect(backend.getData('notificaciones', `cuenta_cu-exp_${HOY}`)).toBeUndefined();
    expect(backend.getData('notificaciones', `cuenta_cu-sin_${HOY}`)).toBeUndefined();
  });

  it('auto-cleanup: libera perfiles de clientes vencidos ayer (1 día / fechaVencimiento < HOY)', async () => {
    backend.seed('clientes', 'cl-ayer', {
      nombre: 'Ayer',
      fechaVencimiento: AYER,
      propietarioId: 'uid-5',
      cuentaId: 'cu-9',
      perfilAsignado: 'p1',
    });
    backend.seed('clientes', 'cl-hoy', {
      nombre: 'Hoy',
      fechaVencimiento: HOY,
      propietarioId: 'uid-5',
      cuentaId: 'cu-9',
      perfilAsignado: 'p2',
    });
    backend.seed('cuentas', 'cu-9', {
      propietarioId: 'uid-5',
      proveedor: 'Netflix',
      estado: 'asignada',
      perfiles: [
        { nombre: 'p1', estado: 'asignado', clienteNombre: 'Ayer' },
        { nombre: 'p2', estado: 'asignado', clienteNombre: 'Hoy' },
      ],
    });

    const res = await generarNotificacionesVencimientos();

    expect(res.perfilesLiberados).toBe(1);
    const perfiles = backend.getData('cuentas', 'cu-9')!.perfiles as Array<Record<string, unknown>>;
    expect(perfiles[0].estado).toBe('disponible');
    expect(perfiles[1].estado).toBe('asignado');
    expect(backend.getData('clientes', 'cl-ayer')!.cuentaId).toBeUndefined();
    expect(backend.getData('clientes', 'cl-hoy')!.cuentaId).toBe('cu-9');
  });

  it('limpiarPerfilesVencidos: diasGracia = 0 desasigna con fechaVencimiento < hoyStr', async () => {
    backend.seed('clientes', 'cl-vencido-1', {
      nombre: 'Vencido1',
      fechaVencimiento: AYER,
      propietarioId: 'uid-6',
      cuentaId: 'cu-10',
      perfilAsignado: 'perfil-1',
    });
    backend.seed('cuentas', 'cu-10', {
      propietarioId: 'uid-6',
      proveedor: 'Disney',
      estado: 'asignada',
      perfiles: [{ nombre: 'perfil-1', estado: 'asignado', clienteNombre: 'Vencido1' }],
    });

    const liberados = await limpiarPerfilesVencidos(0);
    expect(liberados).toBe(1);

    const cuenta = backend.getData('cuentas', 'cu-10')!;
    const perfiles = cuenta.perfiles as Array<Record<string, unknown>>;
    expect(perfiles[0].estado).toBe('disponible');
    expect(cuenta.estado).toBe('disponible');
    expect(backend.getData('clientes', 'cl-vencido-1')!.cuentaId).toBeUndefined();
  });

  it('limpiarPerfilesVencidos: conserva ambas liberaciones en una misma cuenta', async () => {
    const perfiles = ['Ana', 'Bruno'].map((nombre, index) => {
      const perfilAsignado = `p${index}`;
      backend.seed('clientes', `cl-${index}`, {
        nombre, propietarioId: 'uid-1', cuentaId: 'cu-1', perfilAsignado, fechaVencimiento: AYER,
      });
      return { nombre: perfilAsignado, estado: 'asignado', clienteNombre: nombre };
    });
    backend.seed('cuentas', 'cu-1', { propietarioId: 'uid-1', estado: 'asignada', perfiles });

    expect(await limpiarPerfilesVencidos()).toBe(2);
    expect(backend.getData('cuentas', 'cu-1')?.perfiles).toEqual([
      { nombre: 'p0', estado: 'disponible' },
      { nombre: 'p1', estado: 'disponible' },
    ]);
  });

  it('limpiarPerfilesVencidos: conserva las referencias cuando el perfil ya pertenece a otro cliente', async () => {
    const cliente = {
      nombre: 'Ana', propietarioId: 'uid-1', cuentaId: 'cu-1', perfilAsignado: 'p1', fechaVencimiento: AYER,
    };
    const cuenta = {
      propietarioId: 'uid-1',
      estado: 'asignada',
      perfiles: [{ nombre: 'p1', estado: 'asignado', clienteNombre: 'Bruno' }],
    };
    backend.seed('clientes', 'cl-1', cliente);
    backend.seed('cuentas', 'cu-1', cuenta);

    expect(await limpiarPerfilesVencidos()).toBe(0);
    expect(backend.getData('clientes', 'cl-1')).toEqual(cliente);
    expect(backend.getData('cuentas', 'cu-1')).toEqual(cuenta);
  });

  it('limpiarPerfilesVencidos: maneja más de 500 vínculos huérfanos', async () => {
    for (let i = 0; i < 505; i++) {
      backend.seed('clientes', `cl-mass-${i}`, {
        nombre: `Cliente ${i}`,
        fechaVencimiento: AYER,
        propietarioId: 'uid-1',
        cuentaId: 'cu-inexistente',
        perfilAsignado: 'p1',
      });
    }

    const liberados = await limpiarPerfilesVencidos(0);
    expect(liberados).toBe(505);
    expect(backend.getData('clientes', 'cl-mass-0')!.cuentaId).toBeUndefined();
    expect(backend.getData('clientes', 'cl-mass-504')!.cuentaId).toBeUndefined();
  });
});
