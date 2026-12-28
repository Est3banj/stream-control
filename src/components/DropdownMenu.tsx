import React, { useState, useRef, useEffect, useId, useLayoutEffect } from 'react';
import { MoreVertical } from 'lucide-react';

interface Action {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'default' | 'danger';
}

interface DropdownMenuProps {
  actions: Action[];
}

export default function DropdownMenu({ actions }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const id = useId();
  const visibleActions = actions.filter(action => action !== null);
  function openMenu(last = false) {
    focusLast.current = last;
    setOpen(true);
  }

  function closeAndRestoreFocus() {
    setOpen(false);
    trigger.current?.focus();
  }

  useLayoutEffect(() => {
    if (!open) return;
    const items = menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    if (items?.length) items[focusLast.current ? items.length - 1 : 0].focus();
    else menu.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    return () => document.removeEventListener('pointerdown', handleClickOutside);
  }, [open]);

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const last = items.length - 1;
    if (event.key === 'Home') items[0].focus();
    if (event.key === 'End') items[last].focus();
    if (event.key === 'ArrowDown') items[(current + 1) % items.length].focus();
    if (event.key === 'ArrowUp') items[current <= 0 ? last : current - 1].focus();
  }

  return (
    <div
      ref={ref}
      className="relative inline-block"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        id={`${id}-trigger`}
        type="button"
        tabIndex={open ? -1 : undefined}
        aria-label="Acciones"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          openMenu(event.key === 'ArrowUp');
        }}
        className="p-2 rounded-xl bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors"
        title="Acciones"
      >
        <MoreVertical size={18} />
      </button>

      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          tabIndex={-1}
          aria-labelledby={`${id}-trigger`}
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-full mt-1 z-50 min-w-[200px] bg-slate-900 rounded-xl shadow-2xl border border-slate-800 py-1.5 animate-scale-in origin-top-right"
        >
          {visibleActions
            .map((action, idx) => (
              <button
                key={idx}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  closeAndRestoreFocus();
                  action.onClick();
                }}
                disabled={action.disabled}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-300 ${
                  action.variant === 'danger'
                    ? 'text-rose-400 hover:bg-rose-950/40 hover:text-rose-300'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-slate-100'
                } ${action.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
              >
                {action.icon && (
                  <span className="flex-shrink-0">{action.icon}</span>
                )}
                <span>{action.label}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
