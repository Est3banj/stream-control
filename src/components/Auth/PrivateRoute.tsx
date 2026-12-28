import React from 'react';
import { Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import LoadingScreen from '../LoadingScreen';

interface PrivateRouteProps {
  children: React.ReactNode;
  roles?: string[];
}

export default function PrivateRoute({ children, roles }: PrivateRouteProps) {
  const { user, loading, profileError, retryProfile, logout } = useAuth();

  if (loading) {
    return <LoadingScreen minHeight="h-screen" mensaje="Verificando sesión..." />;
  }

  if (profileError) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-semibold text-slate-100">No se pudo abrir la sesión</h1>
          <p role="alert" className="mt-2 text-slate-300">{profileError}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              className="rounded-lg bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
              onClick={() => void retryProfile()}
            >
              Reintentar
            </button>
            <button
              type="button"
              className="rounded-lg px-4 py-2 text-slate-300 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
              onClick={() => void logout().catch(() => toast.error('No pudimos cerrar la sesión. Intentá de nuevo.'))}
            >
              Cerrar sesión
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  // Email sin verificar → bloqueo total (excepto admins y Google que ya verifica)
  const isVerified = Boolean(user.emailVerified || user.rol === 'admin');
  if (!isVerified) {
    return <Navigate to="/verificar-email" replace />;
  }

  if (roles && (!user.rol || !roles.includes(user.rol))) {
    return <Navigate to="/" replace />;
  }

  return children;
}
