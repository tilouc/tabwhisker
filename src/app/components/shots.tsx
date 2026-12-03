// the strip of captured screenshots and accessible full-size preview lightbox.

import { useEffect, useRef, useState } from 'react';
import type { Shot } from '~/app/state/shots';
import { MAX_SHOTS } from '~/app/state/shots';

function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} b` : `${Math.round(bytes / 1024)} kb`;
}

export function ImageLightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose(): void;
}): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-canvas/90 p-3 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="screenshot preview"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-full max-w-full items-center justify-center"
        onClick={(event) => event.stopPropagation()}
      >
        <img
          src={src}
          alt={alt}
          onClick={onClose}
          className="max-h-[calc(100vh-24px)] max-w-[calc(100vw-24px)] cursor-zoom-out rounded-lg border border-border object-contain shadow-2xl"
        />
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="close preview"
          title="close (esc)"
          className="absolute top-2 right-2 flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-border bg-surface/90 text-[15px] leading-none text-foreground transition-all duration-150 hover:border-border-strong hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function ShotStrip({
  shots,
  onRemove,
  label,
}: {
  shots: Shot[];
  onRemove(id: string): void;
  label?: string;
}): JSX.Element | null {
  const [preview, setPreview] = useState<Shot | null>(null);
  if (!shots.length) return null;

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5" role="list" aria-label={label ?? 'captured screenshots'}>
        {shots.map((shot, index) => (
          <div
            key={shot.id}
            role="listitem"
            data-shot
            className="group relative h-[44px] w-[66px] overflow-hidden rounded-lg border border-border bg-canvas transition-all duration-150 hover:border-border-strong"
          >
            <button
              type="button"
              data-shot-open
              className="block h-full w-full cursor-zoom-in border-0 bg-canvas p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
              onClick={() => setPreview(shot)}
              title={`screenshot ${index + 1} — ${kb(shot.bytes)}`}
              aria-label={`preview screenshot ${index + 1} (${kb(shot.bytes)})`}
            >
              <img
                src={shot.dataUrl}
                alt={`screenshot ${index + 1}`}
                className="h-full w-full object-cover object-top-left transition-transform duration-200 ease-out group-hover:scale-[1.04]"
              />
            </button>
            <button
              type="button"
              data-shot-remove
              className="absolute top-0.5 right-0.5 flex h-4 w-4 cursor-pointer items-center justify-center rounded bg-canvas/85 text-[11px] leading-none text-foreground opacity-85 transition-all duration-150 hover:bg-destructive hover:text-accent-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              onClick={() => onRemove(shot.id)}
              aria-label={`remove screenshot ${index + 1}`}
            >
              ×
            </button>
            <span
              className="pointer-events-none absolute bottom-0.5 left-0.5 rounded bg-canvas/85 px-1 text-[10px] leading-tight tabular-nums text-foreground"
              aria-hidden="true"
            >
              {index + 1}
            </span>
          </div>
        ))}
        <span className="ml-0.5 text-[11px] tabular-nums text-subtle">
          {shots.length}/{MAX_SHOTS}
        </span>
      </div>

      {preview ? (
        <ImageLightbox
          src={preview.dataUrl}
          alt="screenshot, full size"
          onClose={() => setPreview(null)}
        />
      ) : null}
    </>
  );
}
