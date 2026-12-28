import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Ventas from './Ventas';

const { getDoc, getDocs } = vi.hoisted(() => ({ getDoc: vi.fn(), getDocs: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uid: 'owner' } }) }));
vi.mock('../firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, _collection: string, id: string) => id,
  collection: () => 'ventas',
  where: (field: string, _operator: string, value: string) => ({ field, value }),
  query: (...clauses: unknown[]) => clauses,
  getDoc,
  getDocs,
}));
vi.mock('../components/VentasForm', () => ({
  default: ({ initialData }: { initialData?: unknown }) => <output data-testid="form">{JSON.stringify(initialData ?? null)}</output>,
}));

function TestRoute() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/ventas')}>Nueva venta</button>
      <Ventas />
    </>
  );
}

function openRenewal() {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/ventas', state: { clienteId: 'cliente-1' } }]}>
      <TestRoute />
    </MemoryRouter>,
  );
}

describe('Renovación en Ventas', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getDoc.mockResolvedValue({
      exists: () => true,
      id: 'cliente-1',
      data: () => ({ nombre: 'Ana', telefono: '+57 123', plataforma: 'Netflix', propietarioId: 'owner' }),
    });
  });

  it('omits a newer namesake and preserves compatible legacy sale values', async () => {
    getDocs.mockResolvedValueOnce({ docs: [] }).mockResolvedValueOnce({
      docs: [
        { data: () => ({ plataforma: 'Netflix', telefono: '987', fechaVenta: '2026-02-01', precioVenta: 999 }) },
        { data: () => ({ plataforma: 'Netflix', telefono: '57123', fechaVenta: '2026-01-01', precioVenta: 20, perfil: 'Ana', pinPerfil: '1234' }) },
      ],
    });
    openRenewal();
    const form = await screen.findByTestId('form');
    expect(JSON.parse(form.textContent || '')).toMatchObject({
      clienteId: 'cliente-1',
      propietarioId: 'owner',
      precioVenta: 20,
      perfiles: [{ nombre: 'Ana', pin: '1234' }],
    });
  });

  it('does not repopulate a fresh sale after leaving a pending renewal', async () => {
    let finishHistory!: (result: { docs: [] }) => void;
    getDocs.mockReturnValueOnce(new Promise((resolve) => { finishHistory = resolve; }));
    getDocs.mockResolvedValue({ docs: [] });
    openRenewal();
    expect(screen.queryByTestId('form')).toBeNull();
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Nueva venta' }));
    await act(async () => finishHistory({ docs: [] }));
    expect(screen.getByTestId('form').textContent).toBe('null');
  });
});
