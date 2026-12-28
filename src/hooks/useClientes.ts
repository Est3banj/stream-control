import { createScopedCollectionHook } from './useScopedCollection';
import type { UseClientesReturn } from '../types/hooks';
import type { Cliente } from '../types/cliente';

const useClientesCollection = createScopedCollectionHook('clientes', (doc, today) => {
  const cliente = { id: doc.id, ...doc.data() } as Cliente;
  cliente.diasRestantes = cliente.fechaVencimiento
    ? Math.ceil((new Date(`${cliente.fechaVencimiento}T00:00:00`).getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
    : null;
  return cliente;
});

export default function useClientes(user: { uid?: string; rol?: string } | null): Pick<UseClientesReturn, 'clientes' | 'loading' | 'error'> {
  const { data: clientes, loading, error } = useClientesCollection(user);
  return { clientes, loading, error };
}
