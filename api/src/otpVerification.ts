import * as crypto from 'crypto';
import type { AuthedReq } from './registry.js';
import { APIError } from './errors.js';
import { getDb, getAdmin } from './firebase.js';
import { sendOtpEmail } from './email.js';
import { checkAndIncrement } from './rateLimit.js';

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_INTENTOS = 5;

const normalizeEmail = (email: unknown): string => typeof email === 'string' ? email.trim().toLowerCase() : '';
const hash = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');
const inactiveCode = () => new APIError('not-found', 'No hay un código activo para este correo o ya expiró');

async function requireEmailOwner(uid: string | undefined, email: string): Promise<string> {
  if (!uid) throw new APIError('unauthenticated', 'Iniciá sesión para verificar tu correo');
  const user = await getAdmin().auth().getUser(uid).catch((error: unknown) => {
    if ((error as { code?: string })?.code === 'auth/user-not-found') return null;
    throw error;
  });
  if (!user || user.disabled || normalizeEmail(user.email) !== email) {
    throw new APIError('permission-denied', 'El correo no corresponde a la cuenta de la sesión');
  }
  return uid;
}

export async function enviarCodigoOTP(req: AuthedReq): Promise<unknown> {
  const data = (req.data ?? {}) as Record<string, unknown>;
  const email = normalizeEmail(data.email);
  const nombre = String(data.nombre ?? '').trim() || 'Usuario';

  if (!email.includes('@')) {
    throw new APIError('invalid-argument', 'Correo electrónico inválido');
  }

  const uid = await requireEmailOwner(req.auth?.uid, email);
  const emailHash = hash(email);
  await checkAndIncrement('otp-email', emailHash, 1, 60_000, 'Esperá un minuto antes de solicitar otro código OTP');
  const otp = crypto.randomInt(100000, 1000000).toString();
  const now = Date.now();
  await getDb().collection('otpsVerificacion').doc(emailHash).set({
    uid,
    email,
    nombre,
    otpHash: hash(otp),
    expira: now + OTP_TTL_MS,
    intentos: 0,
    maxIntentos: MAX_INTENTOS,
    creado: now,
  });

  await sendOtpEmail(email, nombre, otp);
  return { success: true, message: 'Código de verificación enviado' };
}

export async function verificarCodigoOTP(req: AuthedReq): Promise<unknown> {
  const data = (req.data ?? {}) as Record<string, unknown>;
  const email = normalizeEmail(data.email);
  const codigo = String(data.codigo ?? '').trim();

  if (!email.includes('@') || !/^\d{6}$/.test(codigo)) {
    throw new APIError('invalid-argument', 'Email y código de 6 dígitos son requeridos');
  }

  const uid = await requireEmailOwner(req.auth?.uid, email);
  const db = getDb();
  const otpRef = db.collection('otpsVerificacion').doc(hash(email));
  const userRef = db.collection('usuarios').doc(uid);
  const inputHash = hash(codigo);

  // Return expected errors so Firestore commits the attempt or deletion before responding.
  const error = await db.runTransaction(async (tx) => {
    const challenge = (await tx.get(otpRef)).data();
    if (!challenge) return inactiveCode();

    // Old challenges have no account binding. A resend replaces them safely.
    if (challenge.uid !== uid || challenge.email !== email) return inactiveCode();

    const now = Date.now();
    if (!Number.isFinite(challenge.expira) || now >= challenge.expira) {
      tx.delete(otpRef);
      return new APIError('deadline-exceeded', 'El código ha expirado. Solicitá uno nuevo.');
    }

    if (!Number.isInteger(challenge.intentos) || challenge.intentos < 0 ||
        challenge.intentos >= MAX_INTENTOS || challenge.maxIntentos !== MAX_INTENTOS) {
      tx.delete(otpRef);
      return new APIError('resource-exhausted', 'Superaste el límite de intentos. Solicitá un nuevo código.');
    }

    if (inputHash !== challenge.otpHash) {
      const intentos = challenge.intentos + 1;
      const restantes = MAX_INTENTOS - intentos;
      if (restantes === 0) {
        tx.delete(otpRef);
        return new APIError('resource-exhausted', 'Código incorrecto. Superaste el límite de intentos.');
      }
      tx.update(otpRef, { intentos });
      return new APIError('invalid-argument', `Código incorrecto. Te quedan ${restantes} intento${restantes === 1 ? '' : 's'}.`);
    }

    const profile = (await tx.get(userRef)).data();
    if (!profile || (normalizeEmail(profile.correo) || normalizeEmail(profile.email)) !== email) {
      return new APIError('failed-precondition', 'El correo del perfil no coincide con la cuenta de la sesión');
    }

    tx.update(userRef, { emailVerified: true, verificadoEn: now });
    tx.delete(otpRef);
    return null;
  });
  if (error) throw error;

  // Auth does not participate in Firestore transactions. Recheck the address before syncing.
  try {
    await requireEmailOwner(uid, email);
    await getAdmin().auth().updateUser(uid, { emailVerified: true });
  } catch (authErr) {
    console.warn('⚠️ Admin Auth updateUser notice (Firestore updated successfully):', authErr);
  }

  return { success: true, message: 'Email verificado con éxito' };
}
