import { useCallback, useState } from 'react';

/** An actionable entry in a right-click / long-press menu. */
export interface ContextMenuAction {
  key: string;
  label: string;
  icon: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Tooltip explaining why a disabled item can't be used. */
  disabledReason?: string;
  divider?: false;
}

/** A horizontal separator between groups of actions. */
export interface ContextMenuDivider {
  divider: true;
}

export type ContextMenuItem = ContextMenuAction | ContextMenuDivider;

export interface ContextMenuState {
  x: number;
  y: number;
  id: string;
  items: ContextMenuItem[];
}

/** A point-bearing event: a mouse event, a touch event, or useLongPress's synthetic one. */
export interface MenuTriggerEvent {
  clientX?: number;
  clientY?: number;
  touches?: ArrayLike<{ clientX: number; clientY: number }>;
  changedTouches?: ArrayLike<{ clientX: number; clientY: number }>;
  preventDefault?: () => void;
}

export type OpenMenu = (e: MenuTriggerEvent, id: string, items: ContextMenuItem[]) => void;

// Shared open/close state for the app-wide right-click context menu. Only one
// menu is ever open at a time — `id` is an opaque caller-chosen key (e.g.
// `note-42`) used to highlight the specific row/card the menu applies to.
export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  const openMenu = useCallback<OpenMenu>((e, id, items) => {
    e.preventDefault?.();
    const point = e.touches?.[0] || e.changedTouches?.[0] || e;
    setMenu({ x: point.clientX ?? 0, y: point.clientY ?? 0, id, items });
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  return { menu, openMenu, closeMenu };
}
