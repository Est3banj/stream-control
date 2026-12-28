import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import DropdownMenu from './DropdownMenu';

it('moves focus through enabled actions, restores it on selection or Escape, and lets Tab leave', async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(
    <>
      <button type="button">Anterior</button>
      <DropdownMenu actions={[
        { label: 'Editar', onClick },
        { label: 'Renovar', onClick, disabled: true },
        { label: 'Eliminar', onClick },
      ]} />
      <button type="button">Siguiente</button>
    </>,
  );
  const trigger = screen.getByRole('button', { name: 'Acciones' });
  await user.tab();
  await user.tab();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitem', { name: 'Editar' })).toHaveFocus();

  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('menuitem', { name: 'Eliminar' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');

  await user.keyboard('{ArrowUp}{Escape}');
  expect(trigger).toHaveFocus();
  await user.keyboard('{Enter}{Tab}');
  expect(screen.getByRole('button', { name: 'Siguiente' })).toHaveFocus();
  expect(screen.queryByRole('menu')).toBeNull();
  await user.tab({ shift: true });
  await user.keyboard(' ');
  expect(screen.getByRole('menuitem', { name: 'Editar' })).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByRole('button', { name: 'Anterior' })).toHaveFocus();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('only listens for outside pointer events while open', () => {
  const add = vi.spyOn(document, 'addEventListener');
  const remove = vi.spyOn(document, 'removeEventListener');
  try {
    render(<DropdownMenu actions={[{ label: 'Editar', onClick: vi.fn() }]} />);
    expect(add).not.toHaveBeenCalledWith('pointerdown', expect.any(Function));
    fireEvent.click(screen.getByRole('button', { name: 'Acciones' }));
    expect(add).toHaveBeenCalledWith('pointerdown', expect.any(Function));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(remove).toHaveBeenCalledWith('pointerdown', expect.any(Function));
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});
