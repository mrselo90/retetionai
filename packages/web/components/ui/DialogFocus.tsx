'use client';

import { useEffect, useRef } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])';

/**
 * Keyboard behaviour for the role="dialog" element it is placed in: focus moves
 * in when it opens, Tab stays inside, Escape closes, and focus goes back to the
 * control that opened it. Without this the keyboard kept working the page
 * behind the dialog.
 */
export function DialogFocus({ onClose }: { onClose: () => void }) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const dialog = markerRef.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) return;
      const inside = dialog.contains(document.activeElement);
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (!inside || document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      opener?.focus?.();
    };
  }, []);

  return <span ref={markerRef} hidden />;
}
