import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

export interface GifPreviewImageProps {
  src: string;
  alt: string;
  onError?: () => void;
  style?: React.CSSProperties;
  containerStyle?: React.CSSProperties;
  badgePosition?: 'bottom-left' | 'bottom-right';
  forcePlay?: boolean;
}

const DATA_GIF_PREFIX = 'data:image/gif;base64,';

// Shared module-level IntersectionObserver so GIF-heavy boards don't allocate N observers.
const gifObserverCallbacks = new WeakMap<Element, (isIntersecting: boolean) => void>();
let sharedGifObserver: IntersectionObserver | null = null;

function getSharedGifObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedGifObserver) {
    sharedGifObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const cb = gifObserverCallbacks.get(entry.target);
          if (cb) cb(entry.isIntersecting);
        }
      },
      {
        rootMargin: '80px 0px',
        threshold: 0.05,
      },
    );
  }
  return sharedGifObserver;
}

/**
 * Viewport-aware GIF preview component:
 * - Automatically plays when inside the viewport via shared IntersectionObserver.
 * - Stops animation decoding when scrolled offscreen to save CPU/battery.
 * - Captures a crisp static first frame for embedded data:image/gif URIs
 *   without ever setting crossOrigin on remote URLs (preserves non-CORS CDNs).
 * - Respects prefers-reduced-motion and allows click-to-toggle on the GIF pill.
 */
export const GifPreviewImage: React.FC<GifPreviewImageProps> = ({
  src,
  alt,
  onError,
  style,
  containerStyle,
  badgePosition = 'bottom-left',
  forcePlay = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isInView, setIsInView] = useState<boolean>(() => {
    if (forcePlay) return true;
    return typeof IntersectionObserver === 'undefined';
  });
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [manualOverride, setManualOverride] = useState<'play' | 'pause' | null>(null);
  const [stillFrame, setStillFrame] = useState<string | null>(null);

  const isDataGif = src.startsWith(DATA_GIF_PREFIX);

  // Track viewport visibility via shared observer
  useEffect(() => {
    if (forcePlay) {
      setIsInView(true);
      return;
    }
    const node = containerRef.current;
    const observer = getSharedGifObserver();
    if (!node || !observer) {
      setIsInView(true);
      return;
    }

    gifObserverCallbacks.set(node, setIsInView);
    observer.observe(node);
    return () => {
      gifObserverCallbacks.delete(node);
      observer.unobserve(node);
    };
  }, [forcePlay]);

  // Respect system reduced-motion preference
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = (event: MediaQueryListEvent) => setPrefersReducedMotion(event.matches);
    setPrefersReducedMotion(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    return undefined;
  }, []);

  // Reset captured first frame when src changes
  useEffect(() => {
    setStillFrame(null);
    setManualOverride(null);
  }, [src]);

  const shouldPlay =
    isInView && (prefersReducedMotion ? manualOverride === 'play' : manualOverride !== 'pause');

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    if (!isDataGif || stillFrame) return;
    const img = e.currentTarget;
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) return;

    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, width, height);
      const snapshot = canvas.toDataURL('image/png');
      if (snapshot.startsWith('data:image/png;base64,')) {
        setStillFrame(snapshot);
      }
    } catch {
      // Ignore canvas capture failures cleanly
    }
  };

  const handleTogglePlayback = (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setManualOverride((prev) => {
      if (prev === 'play') return 'pause';
      if (prev === 'pause') return 'play';
      return shouldPlay ? 'pause' : 'play';
    });
  };

  const badgeOffsetStyle: React.CSSProperties =
    badgePosition === 'bottom-right'
      ? { bottom: '8px', right: '8px' }
      : { bottom: '8px', left: '8px' };

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: 'var(--bg-secondary)',
        overflow: 'hidden',
        ...containerStyle,
      }}
    >
      {shouldPlay ? (
        <img
          src={src}
          alt={alt}
          loading="eager"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={handleImageLoad}
          onError={onError}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            ...style,
          }}
        />
      ) : stillFrame ? (
        <img
          src={stillFrame}
          alt={alt}
          decoding="async"
          draggable={false}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            filter: 'brightness(0.92)',
            ...style,
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            minHeight: style?.maxHeight ? '140px' : undefined,
            aspectRatio: style?.aspectRatio || '16 / 9',
            background: 'var(--bg-secondary)',
            color: 'var(--text-muted)',
            fontSize: '11px',
            fontFamily: 'var(--font-mono)',
            letterSpacing: '0.06em',
          }}
        >
          <span>GIF</span>
        </div>
      )}

      <span
        role="button"
        tabIndex={0}
        aria-label={shouldPlay ? 'Pause GIF' : 'Play GIF'}
        aria-pressed={shouldPlay}
        title={shouldPlay ? 'Playing in viewport (click to pause)' : 'Paused (click to play)'}
        onClick={handleTogglePlayback}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setManualOverride(shouldPlay ? 'pause' : 'play');
          }
        }}
        style={{
          position: 'absolute',
          ...badgeOffsetStyle,
          zIndex: 3,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: '2px 7px',
          borderRadius: '999px',
          background: 'rgba(10, 12, 18, 0.72)',
          backdropFilter: 'blur(4px)',
          border: '1px solid rgba(255, 255, 255, 0.16)',
          color: '#f8fafc',
          fontSize: '9.5px',
          fontFamily: 'var(--font-mono)',
          fontWeight: 700,
          letterSpacing: '0.05em',
          lineHeight: 1.4,
          cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        {shouldPlay ? (
          <Pause size={9} strokeWidth={2.5} aria-hidden="true" />
        ) : (
          <Play size={9} strokeWidth={2.5} fill="currentColor" aria-hidden="true" />
        )}
        <span>GIF</span>
      </span>
    </div>
  );
};
