// strip of captured screenshots and accessible full-size preview lightbox.

import { useEffect, useRef, useState } from 'react';
import { IconClose } from '~/app/components/icons';
import { MAX_SHOTS, type Shot } from '~/app/state/shots';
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
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t(uiLanguage, 'shots.previewAria')}
      onClick={onClose}
    >
      <div className="lightbox-inner" onClick={(event) => event.stopPropagation()}>
        <img src={src} alt={alt} onClick={onClose} />
        <button
          ref={closeRef}
          type="button"
          className="key sq lightbox-close"
          onClick={onClose}
          aria-label={t(uiLanguage, 'shots.closePreviewAria')}
          title={t(uiLanguage, 'shots.closePreviewTitle')}
        >
          <IconClose size={16} />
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
      <div className="shot-strip" role="list" aria-label={label ?? t(uiLanguage, 'shots.listAria')}>
        {shots.map((shot, index) => {
          const n = index + 1;
          const size = kb(shot.bytes);
          return (
            <div key={shot.id} role="listitem" data-shot className="shot-item">
              <button
                type="button"
                data-shot-open
                className="shot-open"
                onClick={() => setPreview(shot)}
                title={t(uiLanguage, 'shots.itemTitle', { n, size })}
                aria-label={t(uiLanguage, 'shots.previewItemAria', { n, size })}
              >
                <img src={shot.dataUrl} alt={t(uiLanguage, 'shots.itemAlt', { n })} />
              </button>
              <button
                type="button"
                data-shot-remove
                className="shot-remove"
                onClick={() => onRemove(shot.id)}
                aria-label={t(uiLanguage, 'shots.removeAria', { n })}
              >
                <IconClose size={14} />
              </button>
              <span className="shot-num" aria-hidden="true">
                {n}
              </span>
            </div>
          );
        })}
        <span className="shot-count">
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
