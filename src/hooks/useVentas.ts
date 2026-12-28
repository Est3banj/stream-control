import { createScopedCollectionHook } from './useScopedCollection';
import type { UseVentasReturn } from '../types/hooks';
import type { Venta } from '../types/venta';

const useVentasCollection = createScopedCollectionHook('ventas', doc => ({
  id: doc.id,
  ...doc.data(),
}) as Venta);

export default function useVentas(user: { uid?: string; rol?: string } | null): Pick<UseVentasReturn, 'ventas' | 'loading' | 'error'> {
  const { data: ventas, loading, error } = useVentasCollection(user);
  return { ventas, loading, error };
}
