import { act, renderHook, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext';

const firebase = vi.hoisted(() => ({
  auth: { currentUser: null as User | null },
  getProfile: vi.fn(),
  signOut: vi.fn(),
  signIn: vi.fn(),
  createUser: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  addDoc: vi.fn(),
  credential: vi.fn(),
  reauthenticate: vi.fn(),
  verifyBeforeUpdateEmail: vi.fn(),
  updatePassword: vi.fn(),
  callFunction: vi.fn(),
  observe: vi.fn(),
}));

vi.mock('../firebase', () => ({ auth: firebase.auth, db: {} }));
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: firebase.observe,
  signOut: firebase.signOut,
  signInWithEmailAndPassword: firebase.signIn,
  createUserWithEmailAndPassword: firebase.createUser,
  signInWithPopup: firebase.signIn,
  GoogleAuthProvider: class {},
  EmailAuthProvider: { credential: firebase.credential },
  reauthenticateWithCredential: firebase.reauthenticate,
  verifyBeforeUpdateEmail: firebase.verifyBeforeUpdateEmail,
  updatePassword: firebase.updatePassword,
}));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db, _collection, uid) => uid),
  getDocFromServer: firebase.getProfile,
  setDoc: firebase.setDoc,
  updateDoc: firebase.updateDoc,
  collection: vi.fn((_db, name) => name),
  addDoc: firebase.addDoc,
}));
vi.mock('../lib/apiClient', () => ({ callFunction: firebase.callFunction }));

const account = {
  uid: 'user-1',
  email: 'user@example.com',
  emailVerified: true,
  reload: vi.fn().mockResolvedValue(undefined),
} as unknown as User;
const activeProfile = { estado: 'activo', rol: 'usuario' };
const snapshot = (profile: Record<string, unknown> | null) => ({
  exists: () => profile !== null,
  data: () => profile,
});

let notify: (user: User | null) => void;
function changeSession(user: User | null) {
  firebase.auth.currentUser = user;
  notify(user);
}

beforeEach(() => {
  vi.clearAllMocks();
  firebase.auth.currentUser = null;
  firebase.observe.mockImplementation((_auth, callback) => {
    notify = callback;
    notify(firebase.auth.currentUser);
    return vi.fn();
  });
  firebase.signIn.mockImplementation(async () => {
    changeSession(account);
    return { user: account };
  });
  firebase.createUser.mockImplementation(async () => {
    const unverified = { ...account, emailVerified: false } as User;
    changeSession(unverified);
    return { user: unverified };
  });
  firebase.signOut.mockImplementation(async () => changeSession(null));
  firebase.getProfile.mockResolvedValue(snapshot(activeProfile));
  firebase.callFunction.mockResolvedValue(undefined);
});

describe('AuthProvider security notifications', () => {
  it('updates the password, writes only V2 and retries only the V2 route', async () => {
    firebase.auth.currentUser = account;
    firebase.addDoc.mockResolvedValue({ id: 'notification-1' });
    firebase.callFunction.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.uid).toBe(account.uid));

    await act(async () => result.current.updateUserPassword('new-password', 'current-password'));

    expect(firebase.updatePassword).toHaveBeenCalledWith(account, 'new-password');
    expect(firebase.addDoc.mock.calls).toEqual([['notificacionesEmailV2', {
      uid: account.uid, tipo: 'password_changed', fecha: expect.any(String),
    }]]);
    expect(firebase.callFunction.mock.calls).toEqual([
      ['onNotificacionEmailV2', { notificacionId: 'notification-1' }],
      ['onNotificacionEmailV2', { notificacionId: 'notification-1' }],
    ]);
  });

  it('does not fall back to the legacy queue when the V2 write fails', async () => {
    firebase.auth.currentUser = account;
    firebase.addDoc.mockRejectedValueOnce(new Error('permission-denied'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.uid).toBe(account.uid));

    await act(async () => result.current.updateUserPassword('new-password', 'current-password'));

    expect(firebase.updatePassword).toHaveBeenCalledOnce();
    expect(firebase.addDoc).toHaveBeenCalledOnce();
    expect(firebase.callFunction).not.toHaveBeenCalled();
  });
});

describe('AuthProvider email changes', () => {
  it('requests Firebase verification without changing the active address or sending an OTP or notice', async () => {
    firebase.auth.currentUser = account;
    firebase.getProfile.mockResolvedValueOnce(snapshot({ ...activeProfile, correo: account.email }));
    const credential = { providerId: 'password' };
    firebase.credential.mockReturnValueOnce(credential);
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.uid).toBe(account.uid));

    await act(async () => result.current.updateUserEmail(' New@example.com ', 'current-password'));

    expect(firebase.credential).toHaveBeenCalledWith(account.email, 'current-password');
    expect(firebase.reauthenticate).toHaveBeenCalledWith(account, credential);
    expect(firebase.verifyBeforeUpdateEmail).toHaveBeenCalledWith(account, 'new@example.com');
    expect(result.current.pendingEmail).toBe('new@example.com');
    expect(result.current.user).toMatchObject({ email: account.email, correo: account.email, emailVerified: true });
    expect(firebase.updateDoc).not.toHaveBeenCalled();
    expect(firebase.addDoc).not.toHaveBeenCalled();
    expect(firebase.callFunction).not.toHaveBeenCalled();
  });

  it('does not mark a rejected verification request as pending', async () => {
    firebase.auth.currentUser = account;
    firebase.getProfile.mockResolvedValueOnce(snapshot({ ...activeProfile, correo: account.email }));
    firebase.verifyBeforeUpdateEmail.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.uid).toBe(account.uid));

    await act(async () => {
      await expect(result.current.updateUserEmail('new@example.com', 'current-password')).rejects.toThrow('offline');
    });

    expect(result.current.pendingEmail).toBeNull();
    expect(firebase.updateDoc).not.toHaveBeenCalled();
  });

  it('clears pending and reconciles the address after signing in with the verified change', async () => {
    firebase.auth.currentUser = account;
    firebase.getProfile.mockResolvedValue(snapshot({ ...activeProfile, correo: account.email }));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.uid).toBe(account.uid));
    await act(async () => result.current.updateUserEmail('new@example.com', 'current-password'));
    expect(result.current.pendingEmail).toBe('new@example.com');

    const changedAccount = { ...account, email: 'new@example.com' } as User;
    firebase.signIn.mockImplementationOnce(async () => {
      changeSession(changedAccount);
      return { user: changedAccount };
    });
    await act(async () => result.current.login('new@example.com', 'current-password'));

    expect(result.current.pendingEmail).toBeNull();
    expect(result.current.user).toMatchObject({ email: changedAccount.email, emailVerified: true });
    expect(firebase.updateDoc).toHaveBeenCalledExactlyOnceWith(account.uid, { correo: changedAccount.email });
    expect(firebase.addDoc).not.toHaveBeenCalled();
  });

  it.each([true, false])('reconciles a changed Auth address only when verified (%s)', async (emailVerified) => {
    const changedAccount = { ...account, email: 'new@example.com', emailVerified } as User;
    firebase.auth.currentUser = changedAccount;
    firebase.getProfile.mockResolvedValueOnce(snapshot({ ...activeProfile, correo: account.email }));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(result.current.user?.email).toBe(changedAccount.email));

    expect(result.current.user?.correo).toBe(changedAccount.email);
    expect(result.current.user?.emailVerified).toBe(emailVerified);
    if (emailVerified) {
      expect(firebase.updateDoc).toHaveBeenCalledExactlyOnceWith(account.uid, { correo: changedAccount.email });
    } else {
      expect(firebase.updateDoc).not.toHaveBeenCalled();
    }
    expect(firebase.addDoc).not.toHaveBeenCalled();
  });
});

describe('AuthProvider account admission', () => {
  it.each([
    ['missing', null, /no registrado/],
    ['inactive', { ...activeProfile, estado: 'inactivo' }, /inactiva/],
    ['expired', { ...activeProfile, activoHasta: '2000-01-01' }, /vencido/],
  ] as const)('rejects a %s profile on restore and password login', async (_status, profile, message) => {
    firebase.getProfile.mockResolvedValue(snapshot(profile));
    firebase.auth.currentUser = account;
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.profileError).toBeNull();
    expect(firebase.signOut).toHaveBeenCalledTimes(1);

    await act(async () => {
      await expect(result.current.login(account.email!, 'password')).rejects.toThrow(message);
    });
    expect(result.current.user).toBeNull();
    expect(firebase.signOut).toHaveBeenCalledTimes(2);
    expect(firebase.getProfile).toHaveBeenCalledTimes(2);
  });

  it('keeps Firebase signed in and loads the authorized profile when retry succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    firebase.getProfile.mockRejectedValueOnce(new Error('offline'));
    firebase.auth.currentUser = account;
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });

    await waitFor(() => expect(result.current.profileError).toMatch(/No pudimos cargar/));
    expect(result.current.user).toBeNull();
    expect(firebase.signOut).not.toHaveBeenCalled();

    await act(async () => result.current.retryProfile());
    expect(result.current.user).toMatchObject({ uid: account.uid, rol: 'usuario', emailVerified: true });
    expect(result.current.profileError).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('keeps an unverified account signed in for OTP after password login', async () => {
    const unverified = { ...account, emailVerified: false } as User;
    firebase.signIn.mockImplementationOnce(async () => {
      changeSession(unverified);
      return { user: unverified };
    });
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });

    await act(async () => {
      await expect(result.current.login(account.email!, 'password')).rejects.toThrow(/Verificá tu correo/);
    });
    expect(result.current.user).toMatchObject({ emailVerified: false });
    expect(firebase.signOut).not.toHaveBeenCalled();

    await act(async () => result.current.verificarCodigo('123456'));
    expect(firebase.callFunction).toHaveBeenCalledWith('verificarCodigoOTP', {
      email: account.email, codigo: '123456',
    });
    expect(result.current.user).toMatchObject({ emailVerified: true });
  });

  it('ignores a profile read that completes after logout', async () => {
    let finishRead!: (profile: ReturnType<typeof snapshot>) => void;
    firebase.getProfile.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    firebase.auth.currentUser = account;
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    await waitFor(() => expect(firebase.getProfile).toHaveBeenCalled());

    await act(async () => result.current.logout());
    await act(async () => finishRead(snapshot({ ...activeProfile, estado: 'inactivo' })));
    expect(firebase.signOut).toHaveBeenCalledTimes(1);
    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('provisions a first-time Google user before admitting the session', async () => {
    firebase.getProfile.mockResolvedValueOnce(snapshot(null));
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });

    await act(async () => result.current.loginWithGoogle());
    expect(firebase.getProfile).toHaveBeenCalledTimes(1);
    expect(firebase.setDoc).toHaveBeenCalledWith(account.uid, expect.objectContaining(activeProfile));
    expect(result.current.user).toMatchObject({ uid: account.uid, emailVerified: true });
    expect(firebase.signOut).not.toHaveBeenCalled();
  });

  it('creates the registration profile and sends OTP without a competing profile read', async () => {
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });

    await act(async () => {
      await result.current.register({
        nombre: 'Usuario', correo: account.email!, password: 'password', moneda: 'COP', tasa: 1,
      });
    });
    expect(firebase.getProfile).not.toHaveBeenCalled();
    expect(result.current.user).toMatchObject({ uid: account.uid, emailVerified: false });
    expect(firebase.callFunction).toHaveBeenCalledWith('enviarCodigoOTP', {
      email: account.email, nombre: 'Usuario',
    });
    expect(firebase.signOut).not.toHaveBeenCalled();
  });
});
