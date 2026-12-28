import { useMemo } from 'react';
import useSuscripciones from './useSuscripciones';
import type { Suscripcion } from '../types/suscripcion';

export interface Permisos {
  /** Nombre del plan actual del usuario */
  planNombre: string | null;
  /** Carga inicial */
  loading: boolean;
  /** Clientes máximos permitidos (Infinity = ilimitado) */
  clienteLimit: number;
  /** Cuentas máximas de streaming permitidas en inventario (Infinity = ilimitado) */
  cuentaLimit: number;
  /** Puede usar Telegram */
  puedeUsarTelegram: boolean;
  /** Puede ver reportes avanzados */
  puedeVerReportesAvanzados: boolean;
  /** Puede exportar a Excel */
  puedeExportarExcel: boolean;
  /** Puede ver dashboard ejecutivo */
  puedeVerDashboardEjecutivo: boolean;
  /** Tiene soporte prioritario */
  tieneSoportePrioritario: boolean;
  /** Tiene soporte 24/7 */
  tieneSoporte247: boolean;
  /** Puede gestionar cuentas de streaming */
  puedeGestionarCuentas: boolean;
  /** Puede generar tokens de consulta de códigos */
  puedeGenerarTokens: boolean;
}

export const PLAN_FEATURES: Record<string, Partial<Permisos>> = {
  Starter: {
    clienteLimit: 20,
    cuentaLimit: 5,
    puedeUsarTelegram: false,
    puedeVerReportesAvanzados: false,
    puedeExportarExcel: true,
    puedeVerDashboardEjecutivo: true,
    tieneSoportePrioritario: false,
    tieneSoporte247: false,
    puedeGestionarCuentas: true,
    puedeGenerarTokens: false,
  },
  Professional: {
    clienteLimit: Infinity,
    cuentaLimit: Infinity,
    puedeUsarTelegram: true,
    puedeVerReportesAvanzados: true,
    puedeExportarExcel: true,
    puedeVerDashboardEjecutivo: true,
    tieneSoportePrioritario: true,
    tieneSoporte247: false,
    puedeGestionarCuentas: true,
    puedeGenerarTokens: false,
  },
  Enterprise: {
    clienteLimit: Infinity,
    cuentaLimit: Infinity,
    puedeUsarTelegram: true,
    puedeVerReportesAvanzados: true,
    puedeExportarExcel: true,
    puedeVerDashboardEjecutivo: true,
    tieneSoportePrioritario: true,
    tieneSoporte247: true,
    puedeGestionarCuentas: true,
    puedeGenerarTokens: true,
  },
};

type EstadoPermisos = Permisos & { error: string | null };

const DEFAULT_PERMISOS: EstadoPermisos = {
  planNombre: null,
  loading: true,
  error: null,
  clienteLimit: 20,
  cuentaLimit: 5,
  puedeUsarTelegram: false,
  puedeVerReportesAvanzados: false,
  puedeExportarExcel: true,
  puedeVerDashboardEjecutivo: true,
  tieneSoportePrioritario: false,
  tieneSoporte247: false,
  puedeGestionarCuentas: true,
  puedeGenerarTokens: false,
};

export function detectarFamilia(nombre: string): string {
  if (!nombre) return 'Starter';
  const n = nombre.toLowerCase().trim();
  if (n === 'admin') return 'Admin';
  if (n.startsWith('enterprise')) return 'Enterprise';
  if (n.startsWith('professional')) return 'Professional';
  if (n === 'starter') return 'Starter';
  // Fallback: si contiene palabras clave en cualquier posición
  if (n.includes('enterprise')) return 'Enterprise';
  if (n.includes('professional') || n.includes('pro')) return 'Professional';
  return 'Starter';
}

export default function usePermisos(
  user: { uid?: string; rol?: string } | null
): EstadoPermisos {
  const isAdmin = user?.rol === 'admin';
  const { suscripciones, loading, error } = useSuscripciones(isAdmin ? null : user);

  return useMemo(() => {
    // Admin no tiene restricciones
    if (isAdmin) {
      if (import.meta.env.DEV) {
        console.log('[usePermisos] Admin detectado — todos los permisos concedidos');
      }
      return {
        planNombre: 'Admin',
        loading: false,
        error: null,
        clienteLimit: Infinity,
        cuentaLimit: Infinity,
        puedeUsarTelegram: true,
        puedeVerReportesAvanzados: true,
        puedeExportarExcel: true,
        puedeVerDashboardEjecutivo: true,
        tieneSoportePrioritario: true,
        tieneSoporte247: true,
        puedeGestionarCuentas: true,
        puedeGenerarTokens: true,
      };
    }

    if (loading) return DEFAULT_PERMISOS;
    if (error) return { ...DEFAULT_PERMISOS, loading: false, error };
    if (!user?.uid) return { ...DEFAULT_PERMISOS, loading: false };

    // Buscar suscripción activa del usuario
    const activa = (suscripciones as Suscripcion[]).find(
      (s) => s.estado === 'activa'
    );

    if (!activa) {
      if (import.meta.env.DEV) {
        console.log('[usePermisos] Sin suscripción activa para', user.uid, '- plan Starter');
      }
      return {
        ...DEFAULT_PERMISOS,
        ...PLAN_FEATURES.Starter,
        loading: false,
        planNombre: 'Starter',
      };
    }

    const familia = detectarFamilia(activa.planNombre);
    const features = PLAN_FEATURES[familia] || PLAN_FEATURES.Starter;

    if (import.meta.env.DEV) {
      console.log('[usePermisos] Plan detectado:', activa.planNombre, '→ familia:', familia, '→ features:', features);
    }

    return {
      planNombre: activa.planNombre,
      loading: false,
      error: null,
      clienteLimit: features.clienteLimit ?? Infinity,
      cuentaLimit: features.cuentaLimit ?? Infinity,
      puedeUsarTelegram: features.puedeUsarTelegram ?? false,
      puedeVerReportesAvanzados: features.puedeVerReportesAvanzados ?? false,
      puedeExportarExcel: features.puedeExportarExcel ?? false,
      puedeVerDashboardEjecutivo: features.puedeVerDashboardEjecutivo ?? false,
      tieneSoportePrioritario: features.tieneSoportePrioritario ?? false,
      tieneSoporte247: features.tieneSoporte247 ?? false,
      puedeGestionarCuentas: features.puedeGestionarCuentas ?? false,
      puedeGenerarTokens: features.puedeGenerarTokens ?? false,
    };
  }, [user, suscripciones, loading, error, isAdmin]);
}
