// the strip of captured screenshots and accessible full-size preview lightbox.

import { useEffect, useRef, useState } from 'react';
import { IconClose } from '~/app/components/icons';
import type { Shot } from '~/app/state/shots';
import { MAX_SHOTS } from '~/app/state/shots';
import { t, type UiLanguage } from '~/shared/i18n';

function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} b` : `${Math.round(bytes / 1024)} kb`;
}

export function ImageLightbox({
  src,
  alt,
  uiLanguage = 'en',
  onClose,
}: {
  src: string;
  alt: string;
  uiLanguage?: UiLanguage;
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
      className="fixed inset-0 z-50 grid place-items-center bg-canvas/95 p-3"
      role="dialog"
      aria-modal="true"
      aria-label={t(uiLanguage, 'shots.previewAria')}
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
          className="max-h-[calc(100vh-24px)] max-w-[calc(100vw-24px)] cursor-zoom-out rounded-md border border-border object-contain shadow-lg"
        />
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t(uiLanguage, 'shots.closePreviewAria')}
          title={t(uiLanguage, 'shots.closePreviewTitle')}
          className="absolute top-2 right-2 flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border border-border bg-surface text-foreground transition-colors duration-150 hover:border-border-strong hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <IconClose size={14} />
        </button>
      </div>
    </div>
  );
}

export function ShotStrip({
  shots,
  onRemove,
  label,
  uiLanguage = 'en',
}: {
  shots: Shot[];
  onRemove(id: string): void;
  label?: string;
  uiLanguage?: UiLanguage;
}): JSX.Element | null {
  const [preview, setPreview] = useState<Shot | null>(null);
  if (!shots.length) return null;

  return (
    <>
      <div
        className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5"
        role="list"
        aria-label={label ?? t(uiLanguage, 'shots.listAria')}
      >
        {shots.map((shot, index) => {
          const n = index + 1;
          const size = kb(shot.bytes);
          return (
            <div
              key={shot.id}
              role="listitem"
              data-shot
              className="relative h-[44px] w-[66px] shrink-0 overflow-hidden rounded-md border border-border bg-canvas transition-colors duration-150 hover:border-border-strong"
            >
              <button
                type="button"
                data-shot-open
                className="block h-full w-full cursor-zoom-in border-0 bg-canvas p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
                onClick={() => setPreview(shot)}
                title={t(uiLanguage, 'shots.itemTitle', { n, size })}
                aria-label={t(uiLanguage, 'shots.previewItemAria', { n, size })}
              >
                <img
                  src={shot.dataUrl}
                  alt={t(uiLanguage, 'shots.itemAlt', { n })}
                  className="h-full w-full object-cover object-top-left"
                />
              </button>
              <button
                type="button"
                data-shot-remove
                className="absolute top-0.5 right-0.5 flex h-4 w-4 cursor-pointer items-center justify-center rounded-sm bg-canvas/85 text-foreground opacity-85 transition-colors duration-150 hover:bg-destructive hover:text-destructive-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={() => onRemove(shot.id)}
                aria-label={t(uiLanguage, 'shots.removeAria', { n })}
              >
                <IconClose size={14} className="h-3 w-3" />
              </button>
              <span
                className="pointer-events-none absolute bottom-0.5 left-0.5 rounded-sm bg-canvas/85 px-1 text-2xs leading-tight tabular-nums text-foreground"
                aria-hidden="true"
              >
                {n}
              </span>
            </div>
          );
        })}
        <span className="ml-0.5 text-2xs tabular-nums text-subtle">
          {shots.length}/{MAX_SHOTS}
        </span>
      </div>

      {preview ? (
        <ImageLightbox
          src={preview.dataUrl}
          alt={t(uiLanguage, 'shots.fullSizeAlt')}
          uiLanguage={uiLanguage}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </>
  );
}
