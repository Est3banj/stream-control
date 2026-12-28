import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { auth, db } from "../firebase";
import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  verifyBeforeUpdateEmail,
} from "firebase/auth";
import { collection, addDoc, doc, getDoc, getDocFromServer, setDoc, updateDoc } from "firebase/firestore";
import { callFunction } from '../lib/apiClient';
import type { User, UserCredential } from 'firebase/auth';
import type { FirebaseUserWithData } from '../types/usuario';

const fireAndForget = (fn: string, data?: unknown): void => {
  callFunction(fn, data).catch(() => callFunction(fn, data).catch(() => undefined));
};

async function encolarNotificacionSeguridad(uid: string, tipo: 'password_changed'): Promise<void> {
  try {
    const ref = await addDoc(collection(db, 'notificacionesEmailV2'), {
      tipo,
      uid,
      fecha: new Date().toISOString(),
    });
    fireAndForget('onNotificacionEmailV2', { notificacionId: ref.id });
  } catch (e) {
    console.error('Error encolando notificación email:', e);
  }
}

interface AuthContextValue {
  user: FirebaseUserWithData | null;
  login: (email: string, password: string) => Promise<UserCredential>;
  loginWithGoogle: () => Promise<void>;
  register: (data: { nombre: string; correo: string; password: string; moneda: string; tasa: number }) => Promise<UserCredential>;
  logout: () => Promise<void>;
  loading: boolean;
  profileError: string | null;
  retryProfile: () => Promise<void>;
  sendVerificationEmail: (overrideEmail?: string, overrideNombre?: string) => Promise<void>;
  enviarCodigoOTP: (overrideEmail?: string, overrideNombre?: string) => Promise<void>;
  verificarCodigo: (codigo: string, overrideEmail?: string) => Promise<void>;
  refreshUser: () => Promise<boolean>;
  updateProfileData: (data: { nombre?: string; moneda?: string; tasa?: number }) => Promise<void>;
  pendingEmail: string | null;
  updateUserEmail: (newEmail: string, currentPassword: string) => Promise<void>;
  updateUserPassword: (newPassword: string, currentPassword: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (ctx === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

/**
 * Verifica si activoHasta está vencido.
 * Soporta string YYYY-MM-DD y Firestore Timestamp.
 */
function isExpired(activoHasta: unknown): boolean {
  if (!activoHasta) return false;

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);

  let fechaLimite: Date;

  if (typeof activoHasta === "string") {
    fechaLimite = new Date(/^\d{4}-\d{2}-\d{2}$/.test(activoHasta) ? `${activoHasta}T00:00:00` : activoHasta);
  } else if (typeof (activoHasta as { toDate?: () => Date }).toDate === 'function') {
    fechaLimite = (activoHasta as { toDate: () => Date }).toDate();
  } else if (activoHasta instanceof Date) {
    fechaLimite = new Date(activoHasta);
  } else {
    return false;
  }

  fechaLimite.setHours(0, 0, 0, 0);
  return fechaLimite < hoy;
}

function buildUser(firebaseUser: User, profile: Record<string, unknown>): FirebaseUserWithData {
  return {
    ...firebaseUser,
    ...profile,
    uid: firebaseUser.uid,
    correo: firebaseUser.email || (profile.correo as string) || (profile.email as string) || '',
    email: firebaseUser.email || (profile.email as string) || (profile.correo as string) || '',
    emailVerified: Boolean(
      firebaseUser.emailVerified ||
      profile.emailVerified === true ||
      profile.emailVerified === 'true' ||
      profile.rol === 'admin'
    ),
  } as FirebaseUserWithData;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<FirebaseUserWithData | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [emailChange, setEmailChange] = useState<{ uid: string; previous: string; next: string } | null>(null);
  const request = useRef(0);
  const interactive = useRef(false);

  const loadProfile = useCallback(async (firebaseUser: User, attempt: number, createGoogleProfile = false) => {
    const isCurrent = () => request.current === attempt && auth.currentUser === firebaseUser;
    let profile: Record<string, unknown> | undefined;
    let authReloaded = false;
    try {
      try {
        await firebaseUser.reload();
        authReloaded = true;
      } catch {
        // Firestore can still provide profile and verification data.
      }
      if (!isCurrent()) return;
      const ref = doc(db, 'usuarios', firebaseUser.uid);
      const snap = await getDocFromServer(ref);
      if (!isCurrent()) return;
      if (snap.exists()) {
        profile = snap.data();
      } else if (createGoogleProfile) {
        profile = {
          nombre: firebaseUser.displayName || 'Usuario Google',
          correo: firebaseUser.email,
          rol: 'usuario',
          estado: 'activo',
          moneda: 'COP',
          tasa: 1,
          activoHasta: null,
          createdAt: new Date().toISOString(),
        };
        await setDoc(ref, profile);
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Error cargando perfil:', error);
      const message = 'No pudimos cargar tu perfil. Intentá de nuevo.';
      setProfileError(message);
      throw new Error(message);
    }

    if (!isCurrent()) return;
    let rejection = '';
    if (!profile) {
      rejection = 'Usuario no registrado en la base de datos';
    } else if (profile.estado === 'inactivo') {
      rejection = 'Tu cuenta está inactiva. Contacta al administrador.';
    } else if (isExpired(profile.activoHasta)) {
      rejection = 'Tu cuenta ha vencido. Contacta al administrador para renovar.';
    }
    if (rejection || !profile) {
      try {
        await signOut(auth);
      } catch (error) {
        if (isCurrent()) setProfileError(rejection);
        console.error('Error cerrando una sesión rechazada:', error);
      }
      throw new Error(rejection);
    }
    if (profile.rol !== 'usuario' && profile.rol !== 'admin') {
      const message = 'Tu perfil no tiene un rol válido. Intentá de nuevo o contactá al administrador.';
      setProfileError(message);
      throw new Error(message);
    }

    // Firebase's hosted action can complete on another device. Only reconcile
    // the profile from a verified address freshly read from Firebase Auth.
    const verifiedEmail = authReloaded && firebaseUser.emailVerified && firebaseUser.email;
    if (verifiedEmail && (profile.correo || profile.email) !== verifiedEmail) {
      try {
        await updateDoc(doc(db, 'usuarios', firebaseUser.uid), { correo: verifiedEmail });
      } catch (error) {
        console.warn('No se pudo sincronizar el correo del perfil:', error);
      }
      if (!isCurrent()) return;
    }

    setEmailChange(change => change?.uid === firebaseUser.uid && change.previous === firebaseUser.email ? change : null);
    const loadedUser = buildUser(firebaseUser, profile);
    setUser(loadedUser);
    return loadedUser;
  }, []);

  const restoreSession = useCallback(async (firebaseUser: User | null) => {
    const attempt = ++request.current;
    setUser(null);
    setProfileError(null);
    setLoading(Boolean(firebaseUser));
    try {
      if (firebaseUser) await loadProfile(firebaseUser, attempt);
    } catch {
      // loadProfile either records a recoverable error or signs out.
    } finally {
      if (request.current === attempt) setLoading(false);
    }
  }, [loadProfile]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      // Interactive flows own the session until profile creation/loading finishes.
      if (!interactive.current && auth.currentUser === firebaseUser) void restoreSession(firebaseUser);
    });
    return () => {
      ++request.current;
      unsubscribe();
    };
  }, [restoreSession]);

  const retryProfile = async () => {
    if (!interactive.current) await restoreSession(auth.currentUser);
  };

  const runInteractive = async <T,>(operation: (attempt: number) => Promise<T>): Promise<T> => {
    if (interactive.current) throw new Error('Ya hay un inicio de sesión en curso.');
    interactive.current = true;
    const attempt = ++request.current;
    setUser(null);
    setProfileError(null);
    setLoading(true);
    try {
      return await operation(attempt);
    } catch (error) {
      // Credential errors can leave an existing Firebase session intact.
      if (request.current === attempt && (error as { code?: string }).code?.startsWith('auth/')) {
        await restoreSession(auth.currentUser);
      }
      throw error;
    } finally {
      interactive.current = false;
      if (request.current === attempt) setLoading(false);
    }
  };

  const login = (email: string, password: string) => runInteractive(async (attempt) => {
    const credential = await signInWithEmailAndPassword(auth, email, password);
    const loadedUser = await loadProfile(credential.user, attempt);
    if (!loadedUser) throw new Error('La sesión cambió. Volvé a iniciar sesión.');
    if (!loadedUser.emailVerified) {
      throw new Error('Verificá tu correo antes de continuar. Revisá tu bandeja de entrada.');
    }
    return credential;
  });

  /**
   * Envía el correo de verificación via Cloud Function (patrón enviarCorreoRecuperacion).
   * Funciona incluso sin sesión activa, solo necesita el email.
   */
  const sendVerificationEmail = async (overrideEmail?: string, overrideNombre?: string): Promise<void> => {
    const email = (overrideEmail || auth.currentUser?.email || user?.correo || (user as unknown as { email?: string })?.email || '').trim().toLowerCase();
    const nombre = overrideNombre || user?.nombre || 'Usuario';
    if (!email) throw new Error('No hay correo asociado a la sesión');
    await callFunction('enviarCorreoVerificacion', { email, nombre });
  };

  /**
   * Envía el código OTP de 6 dígitos via Cloud Function /api/enviarCodigoOTP.
   */
  const enviarCodigoOTP = async (overrideEmail?: string, overrideNombre?: string): Promise<void> => {
    const email = (overrideEmail || auth.currentUser?.email || user?.correo || (user as unknown as { email?: string })?.email || '').trim().toLowerCase();
    const nombre = overrideNombre || user?.nombre || 'Usuario';
    if (!email) throw new Error('No hay correo asociado a la sesión');
    await callFunction('enviarCodigoOTP', { email, nombre });
  };

  /**
   * Valida el código OTP de 6 dígitos via Cloud Function /api/verificarCodigoOTP
   * y recarga el token y perfil del usuario.
   */
  const verificarCodigo = async (codigo: string, overrideEmail?: string): Promise<void> => {
    const email = (overrideEmail || auth.currentUser?.email || user?.correo || (user as unknown as { email?: string })?.email || '').trim().toLowerCase();
    if (!email) throw new Error('No hay correo asociado a la sesión');
    await callFunction('verificarCodigoOTP', { email, codigo });

    // Recargar Firebase Auth y refrescar claims
    try {
      if (auth.currentUser?.reload) {
        await auth.currentUser.reload();
      }
      if (auth.currentUser?.getIdToken) {
        await auth.currentUser.getIdToken(true);
      }
    } catch (err) {
      console.warn('Advertencia al refrescar auth.currentUser tras verificar OTP:', err);
    }

    // Actualizar estado reactivo local inmediatamente
    setUser((prev) => (prev ? ({ ...prev, emailVerified: true } as FirebaseUserWithData) : null));
  };

  /**
   * Recarga el usuario de Firebase Auth y devuelve si ya verificó el correo.
   * Protegido contra llamadas en estados no autenticados o con tokens stale/inválidos (400 Identity Toolkit).
   */
  const refreshUser = async (): Promise<boolean> => {
    const current = auth.currentUser;
    if (!current || !current.uid) return false;

    try {
      if (typeof current.reload === 'function') {
        await current.reload();
      }
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string };
      if (
        error?.code === 'auth/user-not-found' ||
        error?.code === 'auth/user-token-expired' ||
        error?.code === 'auth/invalid-user-token' ||
        error?.code === 'auth/network-request-failed' ||
        error?.message?.includes('INVALID_ID_TOKEN') ||
        error?.message?.includes('TOKEN_EXPIRED')
      ) {
        console.info('refreshUser: sesión no lista o token no válido (' + (error.code || error.message || 'unknown') + ')');
        return false;
      }
      console.warn('refreshUser: advertencia al recargar Firebase Auth user:', err);
    }

    let isVerified = auth.currentUser?.emailVerified ?? false;

    // Backup: Si Firebase Auth aún no lo marca pero Firestore sí
    if (!isVerified && current.uid) {
      try {
        const snap = await getDoc(doc(db, "usuarios", current.uid));
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          if (data?.emailVerified === true || data?.emailVerified === 'true' || data?.rol === 'admin') {
            isVerified = true;
          }
        }
      } catch (err) {
        console.warn('Error consultando estado en Firestore:', err);
      }
    }

    if (isVerified) {
      setUser(prev => prev ? { ...prev, emailVerified: true } as FirebaseUserWithData : null);
    }
    return isVerified;
  };

  const loginWithGoogle = (): Promise<void> => runInteractive(async (attempt) => {
    try {
      const provider = new GoogleAuthProvider();
      const result = await signInWithPopup(auth, provider);
      if (!await loadProfile(result.user, attempt, true)) {
        throw new Error('La sesión cambió. Volvé a iniciar sesión.');
      }
    } catch (error: unknown) {
      const err = error as { code?: string; message?: string };
      if (err.code === 'auth/account-exists-with-different-credential') {
        throw Object.assign(new Error('Ya existe una cuenta con este correo electrónico. Iniciá sesión con tu correo y contraseña.'), { code: err.code });
      }
      throw error;
    }
  });

  const logout = async () => {
    const attempt = ++request.current;
    setEmailChange(null);
    setUser(null);
    setLoading(true);
    try {
      await signOut(auth);
    } finally {
      if (request.current === attempt) await restoreSession(auth.currentUser);
    }
  };

  const register = (data: { nombre: string; correo: string; password: string; moneda: string; tasa: number }) =>
    runInteractive(async (attempt) => {
      const userCredential = await createUserWithEmailAndPassword(auth, data.correo, data.password);
      const uid = userCredential.user.uid;

      const profile = {
        nombre: data.nombre,
        correo: data.correo,
        email: data.correo,
        rol: 'usuario',
        estado: 'activo',
        emailVerified: false,
        moneda: data.moneda,
        tasa: data.tasa,
        activoHasta: null,
        createdAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'usuarios', uid), profile);
      if (request.current !== attempt || auth.currentUser !== userCredential.user) {
        throw new Error('La sesión cambió. Volvé a iniciar sesión.');
      }
      setUser(buildUser(userCredential.user, profile));

      // Post-write trigger v2 onNuevoUsuario → fire-and-forget (1 reintento, no bloquea)
      fireAndForget('onNuevoUsuario');

      // Enviar código OTP de verificación con template personalizado (via Cloud Function)
      try {
        await enviarCodigoOTP(data.correo, data.nombre);
      } catch (err) {
        console.error('Error al enviar código OTP de verificación inicial:', err);
      }

      return userCredential;
    });

  const reauthenticate = async (password: string): Promise<User> => {
    const current = auth.currentUser;
    if (!current?.email) throw new Error("No hay sesión activa");
    const credential = EmailAuthProvider.credential(current.email, password);
    await reauthenticateWithCredential(current, credential);
    return current;
  };

  const updateProfileData = async (data: { nombre?: string; moneda?: string; tasa?: number }): Promise<void> => {
    if (!user?.uid) throw new Error("No hay sesión activa");
    await updateDoc(doc(db, "usuarios", user.uid), data);
    setUser(prev => prev ? { ...prev, ...data } as FirebaseUserWithData : null);
  };

  const updateUserEmail = async (newEmail: string, currentPassword: string): Promise<void> => {
    const previous = auth.currentUser?.email;
    if (!previous) throw new Error("No hay sesión activa");
    const next = newEmail.trim().toLowerCase();
    if (next === previous.toLowerCase()) throw new Error('El nuevo correo no puede ser idéntico al actual');

    const attempt = request.current;
    const current = await reauthenticate(currentPassword);
    const isCurrent = () => request.current === attempt && auth.currentUser === current && current.email === previous;
    if (!isCurrent()) throw new Error('La sesión cambió. Volvé a iniciar sesión.');
    await verifyBeforeUpdateEmail(current, next);
    if (isCurrent()) setEmailChange({ uid: current.uid, previous, next });
  };

  const updateUserPassword = async (newPassword: string, currentPassword: string): Promise<void> => {
    if (!auth.currentUser) throw new Error("No hay sesión activa");
    await reauthenticate(currentPassword);
    await updatePassword(auth.currentUser, newPassword);
    await encolarNotificacionSeguridad(auth.currentUser.uid, 'password_changed');
  };

  const pendingEmail = emailChange && emailChange.uid === user?.uid && emailChange.previous === user.email
    ? emailChange.next
    : null;

  return (
    <AuthContext.Provider value={{ user, login, loginWithGoogle, register, logout, loading, profileError, retryProfile, sendVerificationEmail, enviarCodigoOTP, verificarCodigo, refreshUser, updateProfileData, pendingEmail, updateUserEmail, updateUserPassword }}>
      {children}
    </AuthContext.Provider>
  );
}
