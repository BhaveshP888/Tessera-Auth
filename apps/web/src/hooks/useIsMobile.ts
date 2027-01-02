import { useSyncExternalStore } from 'react';

export const MOBILE_BREAKPOINT = 720;

export function useIsMobile(breakpoint = MOBILE_BREAKPOINT): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onStoreChange);
        return () => mq.removeEventListener('change', onStoreChange);
      }
      return () => {};
    },
    () => {
      if (typeof window === 'undefined') return false;
      if (typeof window.matchMedia === 'function') {
        return window.matchMedia(`(max-width: ${breakpoint}px)`).matches;
      }
      return window.innerWidth <= breakpoint;
    },
    () => false,
  );
}
