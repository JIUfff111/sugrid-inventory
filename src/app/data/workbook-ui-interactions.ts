import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

type DisclosureElement = HTMLDetailsElement;

export function closeDisclosureMenu(details: DisclosureElement | null) {
  if (!details) return;
  details.open = false;
  details.querySelector('summary')?.focus();
}

export function closeDisclosureMenuFromTrigger(trigger: HTMLElement | null) {
  const details = trigger?.closest('details') as DisclosureElement | null;
  closeDisclosureMenu(details);
}

export function handleDisclosureMenuKeyDown(event: ReactKeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== 'Escape' || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  closeDisclosureMenu(event.currentTarget);
}

export function closeDisclosureMenuOnOutsidePointer(details: HTMLDetailsElement | null, target: EventTarget | null) {
  if (!details?.open || typeof Node === 'undefined' || !(target instanceof Node) || details.contains(target)) return;
  details.open = false;
}

export function planDisclosureMenuPlacement({ triggerTop, triggerBottom, boundaryTop, boundaryBottom, menuHeight, heightLimit }: {
  triggerTop: number;
  triggerBottom: number;
  boundaryTop: number;
  boundaryBottom: number;
  menuHeight: number;
  heightLimit: number;
}) {
  const gap = 4;
  const above = Math.max(0, triggerTop - boundaryTop - gap);
  const below = Math.max(0, boundaryBottom - triggerBottom - gap);
  const desiredHeight = Math.min(menuHeight, heightLimit);
  const direction = below >= desiredHeight || (above < desiredHeight && below >= above) ? 'down' : 'up';
  return { direction, maxHeight: Math.max(0, Math.min(desiredHeight, direction === 'up' ? above : below)) } as const;
}

type SaveShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'target'>;

const saveShortcutExcludedTargets = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"][aria-modal="true"]';

export function isWorkbookSaveShortcut(event: SaveShortcutEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return false;
  if (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"]')) return false;

  const target = event.target as (EventTarget & { closest?: (selector: string) => Element | null }) | null;
  return typeof target?.closest !== 'function' || !target.closest(saveShortcutExcludedTargets);
}
