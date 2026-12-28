import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import VentasMayoristas from './VentasMayoristas';
import ConsultaCodigos from './ConsultaCodigos';
import { Timestamp } from 'firebase/firestore';

const { mockPermisos } = vi.hoisted(() => ({ mockPermisos: vi.fn() }));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'user-123', email: 'test@streamcontrol.com', rol: 'usuario' },
  }),
}));

vi.mock('../hooks/usePermisos', () => ({
  default: mockPermisos,
}));

vi.mock('../hooks/useCuentas', () => ({
  default: () => ({
    cuentas: [
      {
        id: 'cuenta-1',
        proveedor: 'Netflix',
        correoCuenta: 'netflix@test.com',
        costo: 30000,
        tipoVenta: 'perfiles',
        estado: 'disponible',
        perfiles: [
          { nombre: 'Perfil 1', pin: '1111', estado: 'disponible' },
          { nombre: 'Perfil 2', pin: '2222', estado: 'disponible' },
        ],
        createdAt: Timestamp.fromMillis(1000),
        updatedAt: Timestamp.fromMillis(1000),
      },
    ],
    loading: false,
  }),
}));

vi.mock('../hooks/useTokens', () => ({
  default: () => ({
    tokens: [
      {
        id: 'token-abc-12345678',
        cuentaId: 'cuenta-1',
        clienteNombre: 'Revendedor Uno',
        activo: true,
        expiraEn: new Date(Date.now() + 86400000 * 10).toISOString(),
        createdAt: new Date().toISOString(),
      },
    ],
    loading: false,
  }),
  revocarToken: vi.fn(),
  reactivarToken: vi.fn(),
}));

vi.mock('../lib/apiClient', () => ({
  callFunction: vi.fn().mockResolvedValue({ url: '/r/token-xyz' }),
}));

vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
}));

describe('VentasMayoristas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPermisos.mockReturnValue({ puedeGenerarTokens: true, loading: false, error: null });
  });

  it.each([VentasMayoristas, ConsultaCodigos])('separates loading and failed access checks in $name', (Page) => {
    mockPermisos.mockReturnValue({ puedeGenerarTokens: false, loading: true, error: null });
    const { rerender } = render(<Page />);
    expect(screen.getByRole('status').textContent).toContain('Verificando acceso');

    mockPermisos.mockReturnValue({ puedeGenerarTokens: false, loading: false, error: 'permission-denied' });
    rerender(<Page />);
    expect(screen.getByRole('alert').textContent).toContain('No pudimos verificar tu plan.');
    expect(screen.getByRole('button', { name: 'Volver a intentar' })).toBeTruthy();
  });

  it('renders header, metrics and tabs', () => {
    render(<VentasMayoristas />);

    expect(screen.getByRole('heading', { level: 1, name: /Ventas Mayoristas/i })).toBeTruthy();
    expect(screen.getByText('Total Links')).toBeTruthy();
    expect(screen.getByText('Activos')).toBeTruthy();
    expect(screen.getByText('Vencidos / Revocados')).toBeTruthy();
    expect(screen.getByText('Nueva Venta Mayorista')).toBeTruthy();
    expect(screen.getByText(/Ventas Mayoristas Activas/i)).toBeTruthy();
  });

  it('can switch between tabs', () => {
    render(<VentasMayoristas />);

    // Click on active links tab
    const activasTabBtn = screen.getByText(/Ventas Mayoristas Activas/i);
    fireEvent.click(activasTabBtn);

    expect(screen.getByText('Revendedor Uno')).toBeTruthy();
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByText('Activo')).toBeTruthy();

    // Click on new sale tab
    const nuevaTabBtn = screen.getByText('Nueva Venta Mayorista');
    fireEvent.click(nuevaTabBtn);

    expect(screen.getByText(/Seleccionar cuenta/i)).toBeTruthy();
  });

  it('shows account perfiles when account is selected in new sale tab', () => {
    render(<VentasMayoristas />);

    const selectCuenta = screen.getByRole('combobox');
    fireEvent.change(selectCuenta, { target: { value: 'cuenta-1' } });

    expect(screen.getByText('Perfil 1')).toBeTruthy();
    expect(screen.getByText('Perfil 2')).toBeTruthy();
    expect(screen.getByText('Nombre del revendedor / sub-distribuidor')).toBeTruthy();
  });

  it('form submit button triggers submission when form is filled with phone', async () => {
    const { callFunction } = await import('../lib/apiClient');
    render(<VentasMayoristas />);

    // Select account
    const selectCuenta = screen.getByRole('combobox');
    fireEvent.change(selectCuenta, { target: { value: 'cuenta-1' } });

    // Select profile
    const checkbox = screen.getAllByRole('checkbox')[0];
    fireEvent.click(checkbox);

    // Enter revendedor name
    const nombreInput = screen.getByPlaceholderText(/Ej: Distribuidor Express/i);
    fireEvent.change(nombreInput, { target: { value: 'Revendedor Pro' } });

    // Enter WhatsApp phone
    const telInput = screen.getByPlaceholderText(/Ej: \+57 300 123 4567/i);
    fireEvent.change(telInput, { target: { value: '+57 300 123 4567' } });

    // Click form submit button
    const submitBtn = screen.getByRole('button', { name: /Registrar Venta Mayorista/i });
    fireEvent.click(submitBtn);

    expect(callFunction).toHaveBeenCalledWith('generarTokenSubdistribuidor', expect.objectContaining({
      cuentaId: 'cuenta-1',
      clienteNombre: 'Revendedor Pro',
      telefono: '+57 300 123 4567',
      cantidad: 1,
    }));
  });
});
