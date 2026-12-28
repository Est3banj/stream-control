import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { collection, doc, getDoc, query, where, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import VentasForm from '../components/VentasForm';
import LoadingScreen from '../components/LoadingScreen';
import type { Cliente } from '../types/cliente';
import type { Venta } from '../types/venta';
import { PlayCircle } from 'lucide-react';
import { getTutorialById } from '../data/tutoriales';
import VideoTutorialModal from '../components/VideoTutorialModal';

type InitialData = NonNullable<React.ComponentProps<typeof VentasForm>['initialData']> & {
  clienteId: string;
  propietarioId: string;
  pinPerfil?: string;
};

type VentaHistorica = Venta & { clienteId?: string };
type Renovacion = { data: InitialData; historialDisponible: boolean } | { error: true };

const digits = (value?: string) => value?.replace(/\D/g, '') || '';
const normalize = (value?: string) => value?.trim().toLowerCase() || '';

function coincideVentaAnterior(venta: VentaHistorica, cliente: Cliente) {
  if (normalize(venta.plataforma) !== normalize(cliente.plataforma)) return false;
  if (venta.clienteId) return venta.clienteId === cliente.id;

  const telefono = digits(cliente.telefono);
  const correo = normalize(cliente.correo);
  const mismoPerfil = cliente.cuentaId && cliente.cuentaId === venta.cuentaId &&
    cliente.perfilAsignado && (cliente.perfilAsignado === (venta.perfilNombre || venta.perfil) ||
      venta.perfiles?.some((perfil) => perfil.nombre === cliente.perfilAsignado));
  return Boolean(mismoPerfil || (telefono && telefono === digits(venta.telefono)) ||
    (correo && correo === normalize(venta.correo)));
}

function fechaHistorica(venta: VentaHistorica) {
  return venta.fechaRegistro?.toMillis?.() ?? (Date.parse(venta.fechaVenta) || 0);
}

async function buscarVentaAnterior(cliente: Cliente) {
  const ventas = collection(db, 'ventas');
  const propietario = where('propietarioId', '==', cliente.propietarioId);
  const latest = async (field: string, value: string) => {
    const snapshot = await getDocs(query(ventas, propietario, where(field, '==', value)));
    return snapshot.docs.map((venta) => venta.data() as VentaHistorica)
      .filter((venta) => coincideVentaAnterior(venta, cliente))
      .sort((a, b) => fechaHistorica(b) - fechaHistorica(a))[0];
  };
  return (await latest('clienteId', cliente.id)) ?? latest('nombre', cliente.nombre);
}

async function cargarRenovacion(clienteId: string, uid: string, isAdmin: boolean): Promise<Renovacion> {
  const snapshot = await getDoc(doc(db, 'clientes', clienteId));
  if (!snapshot.exists()) return { error: true };
  const cliente = { ...snapshot.data(), id: snapshot.id } as Cliente;
  if (!cliente.propietarioId || (!isAdmin && cliente.propietarioId !== uid)) return { error: true };

  const data: InitialData = {
    clienteId: cliente.id,
    propietarioId: cliente.propietarioId,
    nombre: cliente.nombre,
    telefono: cliente.telefono,
    correo: cliente.correo || '',
    plataforma: cliente.plataforma,
    cuentaId: cliente.cuentaId || '',
    perfilNombre: cliente.perfilAsignado || '',
    perfil: cliente.perfilAsignado || '',
    pantallas: cliente.pantallas ?? 1,
  };
  if (data.perfilNombre) data.perfiles = [{ nombre: data.perfilNombre, pin: '' }];

  try {
    const venta = await buscarVentaAnterior(cliente);
    if (venta) {
      data.pantallas = cliente.pantallas ?? venta.pantallas ?? 1;
      data.precioVenta = venta.precioVenta ?? 0;
      data.costoServicio = venta.costoPorPerfil ?? venta.costoServicio ?? 0;

      if (!cliente.cuentaId || cliente.cuentaId === venta.cuentaId) {
        const perfilVenta = venta.perfilNombre || venta.perfil || '';
        data.cuentaId ||= venta.cuentaId || '';
        data.perfilNombre ||= perfilVenta;
        data.perfil = data.perfilNombre;
        if (cliente.perfilAsignado) {
          const perfilActual = venta.perfiles?.find((perfil) => perfil.nombre === cliente.perfilAsignado);
          const pinAnterior = cliente.perfilAsignado === perfilVenta ? venta.perfilPin || venta.pinPerfil : '';
          data.pinPerfil = perfilActual?.pin ?? pinAnterior ?? '';
          data.perfiles = cliente.perfilAsignado === perfilVenta && perfilActual && venta.perfiles
            ? venta.perfiles
            : [{ nombre: cliente.perfilAsignado, pin: data.pinPerfil }];
        } else if (venta.perfiles?.length) {
          data.perfiles = venta.perfiles;
        } else if (data.perfilNombre) {
          data.pinPerfil = venta.perfilPin || venta.pinPerfil || '';
          data.perfiles = [{ nombre: data.perfilNombre, pin: data.pinPerfil }];
        }
      }
    }
    return { data, historialDisponible: true };
  } catch {
    return { data, historialDisponible: false };
  }
}

export default function Ventas() {
  const { user } = useAuth();
  const location = useLocation();
  // Back/forward may still carry the previous route state shape.
  const state = location.state as { clienteId?: string; cliente?: { id?: string } } | null;
  const clienteId = state?.clienteId ?? state?.cliente?.id;
  const isAdmin = user?.rol === 'admin';
  return (
    <RegistroVenta
      key={JSON.stringify([location.key, user?.uid, isAdmin, clienteId])}
      clienteId={clienteId}
      uid={user?.uid}
      isAdmin={isAdmin}
    />
  );
}

function RegistroVenta({ clienteId, uid, isAdmin }: { clienteId?: string; uid?: string; isAdmin: boolean }) {
  const [renovacion, setRenovacion] = useState<Renovacion>();
  const [mostrarTutorial, setMostrarTutorial] = useState(false);
  const tutorialVentas = getTutorialById('registro-ventas');

  useEffect(() => {
    if (!clienteId || !uid) return;
    let active = true;
    cargarRenovacion(clienteId, uid, isAdmin).then(
      (result) => { if (active) setRenovacion(result); },
      () => { if (active) setRenovacion({ error: true }); },
    );
    return () => { active = false; };
  }, [clienteId, uid, isAdmin]);

  const initialData = renovacion && 'data' in renovacion ? renovacion.data : undefined;
  const loading = Boolean(clienteId && uid && !renovacion);
  const error = Boolean(clienteId && (!uid || (renovacion && 'error' in renovacion)));

  return (
    <div className="space-y-6 animate-fade-in text-slate-100">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-4xl sm:text-5xl font-extrabold mb-2 bg-clip-text text-transparent bg-gradient-to-r from-white via-slate-100 to-slate-300">
            Registrar Venta
          </h1>
          <p className="text-slate-400">
            {clienteId
              ? 'Renová el servicio del cliente seleccionado'
              : 'Completa el formulario para registrar una nueva venta'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMostrarTutorial(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-indigo-500/10 hover:bg-indigo-500/20 text-cyan-300 border border-indigo-500/30 transition-all hover:scale-[1.02] shadow-sm cursor-pointer self-start sm:self-auto"
        >
          <PlayCircle size={15} className="text-cyan-400" />
          <span>Guía de Ventas</span>
        </button>
      </div>
      {loading ? (
        <div role="status"><LoadingScreen mensaje="Cargando datos del cliente..." /></div>
      ) : error ? (
        <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-red-200">
          No pudimos cargar el cliente para renovar.{' '}
          <Link to="/gestion-clientes" className="font-semibold underline">Volvé a Clientes e intentá de nuevo.</Link>
        </p>
      ) : (
        <>
          {renovacion && 'data' in renovacion && !renovacion.historialDisponible && (
            <p role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-200">
              No pudimos cargar la venta anterior. Revisá el precio y el costo antes de registrar la renovación.
            </p>
          )}
          <VentasForm initialData={initialData} />
        </>
      )}

      {mostrarTutorial && tutorialVentas && (
        <VideoTutorialModal
          tutorial={tutorialVentas}
          onClose={() => setMostrarTutorial(false)}
        />
      )}
    </div>
  );
}
