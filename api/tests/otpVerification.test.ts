import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as crypto from 'crypto';
import { backend, mockFirebaseModule } from './helpers/setupFirebase.js';
import { mockFirebaseAdmin } from './helpers/firebaseAdminMock.js';
import { createApp } from '../src/app.js';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  sendMail: vi.fn(async (_mail: unknown) => ({ accepted: ['test@example.com'] })),
}));
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: mocks.sendMail }) },
  createTransport: () => ({ sendMail: mocks.sendMail }),
}));
vi.mock('../src/firebase', () => ({
  ...mockFirebaseModule(),
  getAdmin: () => ({ auth: () => ({ ...backend.auth, getUser: mocks.getUser }) }),
}));
vi.mock('firebase-admin', () => mockFirebaseAdmin());

const app = createApp();
const email = 'usuario@example.com';
const uid = 'uid-123';
const code = '123456';
const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const otpId = hash(email);
const challenge = () => backend.getData('otpsVerificacion', otpId);

function seedChallenge(overrides: Record<string, unknown> = {}) {
  backend.seed('otpsVerificacion', otpId, {
    uid, email, otpHash: hash(code),
    expira: Date.now() + 600_000, intentos: 0, maxIntentos: 5,
    ...overrides,
  });
}

function send(data: Record<string, unknown> = { email }, token = uid) {
  const req = request(app).post('/api/enviarCodigoOTP');
  return (token ? req.set('Authorization', `Bearer ${token}`) : req).send({ data });
}

function verify(data: Record<string, unknown> = { email, codigo: code }, token = uid) {
  const req = request(app).post('/api/verificarCodigoOTP');
  return (token ? req.set('Authorization', `Bearer ${token}`) : req).send({ data });
}

describe('OTP Verification API', () => {
  beforeEach(() => {
    backend.reset();
    backend.auth.setToken(uid, { uid, email: 'stale-token@example.com' });
    backend.seed('usuarios', uid, { correo: email, emailVerified: false });
    mocks.getUser.mockReset().mockResolvedValue({ uid, email });
    mocks.sendMail.mockClear();
    process.env.SMTP_USER = 'smtp@example.com';
    process.env.SMTP_PASS = 'smtp-pass';
  });

  it('requires a session for both endpoints', async () => {
    expect((await send({ email }, '')).status).toBe(401);
    expect((await verify({ email, codigo: code }, '')).status).toBe(401);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it('issues and verifies for the current Auth address despite a stale token email', async () => {
    const result = await send({ email: ` ${email.toUpperCase()} `, nombre: 'Juan' });
    expect(result.status).toBe(200);
    expect(challenge()).toMatchObject({ uid, email, intentos: 0, maxIntentos: 5 });
    const mail = mocks.sendMail.mock.calls[0][0] as { to: string; subject: string; html: string };
    expect(mail.to).toBe(email);
    expect(mail.html).toContain('Juan');
    const delivered = mail.subject.match(/\b\d{6}\b/)?.[0];
    expect(delivered).toBeDefined();
    expect(challenge()?.otpHash).toBe(hash(delivered!));
    expect((await verify({ email, codigo: delivered })).status).toBe(200);
    expect(backend.getData('usuarios', uid)?.emailVerified).toBe(true);
    expect(backend.auth.updateUser).toHaveBeenCalledWith(uid, { emailVerified: true });
    expect(challenge()).toBeUndefined();
  });

  it('rate-limits resend per address while allowing immediate delivery after a change', async () => {
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
    const newEmail = 'new@example.com';
    mocks.getUser.mockResolvedValue({ uid, email: newEmail });
    expect((await send({ email: newEmail })).status).toBe(200);
    expect(mocks.sendMail).toHaveBeenCalledTimes(2);
  });

  it('rejects an address that is no longer the current Auth address', async () => {
    seedChallenge();
    mocks.getUser.mockResolvedValue({ uid, email: 'new@example.com' });
    expect((await send()).status).toBe(403);
    expect((await verify()).status).toBe(403);
    expect(challenge()?.intentos).toBe(0);
    expect(mocks.sendMail).not.toHaveBeenCalled();
    expect(backend.auth.updateUser).not.toHaveBeenCalled();
  });

  it('derives the verification target from the session', async () => {
    seedChallenge();
    backend.seed('usuarios', 'other', { correo: 'other@example.com', emailVerified: false });
    expect((await verify({ email, codigo: code, uid: 'other' })).status).toBe(200);
    expect(backend.getData('usuarios', uid)?.emailVerified).toBe(true);
    expect(backend.getData('usuarios', 'other')?.emailVerified).toBe(false);
  });

  it('requires a resend for unbound legacy challenges', async () => {
    seedChallenge({ uid: undefined });
    expect((await verify()).status).toBe(404);
    expect(backend.getData('usuarios', uid)?.emailVerified).toBe(false);
    expect((await send()).status).toBe(200);
    expect(challenge()?.uid).toBe(uid);
  });

  it('rejects a challenge bound to a different account without altering it', async () => {
    seedChallenge({ uid: 'old-owner' });
    expect((await verify()).status).toBe(404);
    expect(challenge()).toMatchObject({ uid: 'old-owner', intentos: 0 });
    expect(backend.auth.updateUser).not.toHaveBeenCalled();
  });

  it('supports profiles with only email and does not rewrite their address', async () => {
    seedChallenge();
    backend.seed('usuarios', uid, { email: email.toUpperCase(), emailVerified: false });
    expect((await verify()).status).toBe(200);
    expect(backend.getData('usuarios', uid)).toMatchObject({ email: email.toUpperCase(), emailVerified: true });
    expect(backend.getData('usuarios', uid)).not.toHaveProperty('correo');
  });

  it('does not use a stale email alias when the canonical profile address changed', async () => {
    seedChallenge();
    backend.seed('usuarios', uid, { correo: 'new@example.com', email, emailVerified: false });
    expect((await verify()).status).toBe(409);
    expect(challenge()).toBeDefined();
    expect(backend.auth.updateUser).not.toHaveBeenCalled();
  });

  it('validates code format and removes expired challenges', async () => {
    seedChallenge({ expira: Date.now() - 1000 });
    expect((await verify({ email, codigo: 'abcdef' })).status).toBe(400);
    expect(challenge()).toBeDefined();
    expect((await verify()).status).toBe(408);
    expect(challenge()).toBeUndefined();
  });

  it('commits parallel failed attempts and atomically exhausts the challenge', async () => {
    seedChallenge({ intentos: 3 });
    const responses = await Promise.all([
      verify({ email, codigo: '654321' }),
      verify({ email, codigo: '654321' }),
    ]);
    expect(responses.map(res => res.status).sort()).toEqual([400, 429]);
    expect(responses.find(res => res.status === 400)?.body.error.message).toContain('1 intento');
    expect(challenge()).toBeUndefined();
    expect((await verify()).status).toBe(404);
    expect(backend.getData('usuarios', uid)?.emailVerified).toBe(false);
  });

  it('consumes once and performs the Auth sync only after the successful commit', async () => {
    seedChallenge();
    const snapshots: unknown[] = [];
    backend.auth.updateUser.mockImplementation(async () => {
      snapshots.push({ challenge: challenge(), verified: backend.getData('usuarios', uid)?.emailVerified });
    });
    const responses = await Promise.all([verify(), verify()]);
    expect(responses.map(res => res.status).sort()).toEqual([200, 404]);
    expect(backend.auth.updateUser).toHaveBeenCalledTimes(1);
    expect(snapshots).toEqual([{ challenge: undefined, verified: true }]);
  });
});
