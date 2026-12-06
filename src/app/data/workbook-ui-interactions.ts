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

type SaveShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'target'>;

const saveShortcutExcludedTargets = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"][aria-modal="true"]';

export function isWorkbookSaveShortcut(event: SaveShortcutEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return false;
  if (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"]')) return false;

  const target = event.target as (EventTarget & { closest?: (selector: string) => Element | null }) | null;
  return typeof target?.closest !== 'function' || !target.closest(saveShortcutExcludedTargets);
}
