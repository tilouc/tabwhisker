// the strip of captured screenshots under the solve controls.

import { useState } from 'react';
import type { Shot } from '~/app/state/shots';
import { MAX_SHOTS } from '~/app/state/shots';

function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} b` : `${Math.round(bytes / 1024)} kb`;
}

export function ShotStrip({
  shots,
  onRemove,
}: {
  shots: Shot[];
  onRemove(id: string): void;
}): JSX.Element | null {
  const [preview, setPreview] = useState<Shot | null>(null);
  if (!shots.length) return null;

  return (
    <>
      <div className="tw-shots">
        {shots.map((shot, index) => (
          <div key={shot.id} className="tw-shot">
            <button
              type="button"
              className="tw-shot-open"
              onClick={() => setPreview(shot)}
              title={`screenshot ${index + 1} — ${kb(shot.bytes)}`}
            >
              <img src={shot.dataUrl} alt={`screenshot ${index + 1}`} />
            </button>
            <button
              type="button"
              className="tw-shot-remove"
              onClick={() => onRemove(shot.id)}
              aria-label={`remove screenshot ${index + 1}`}
            >
              ×
            </button>
            <span className="tw-shot-index">{index + 1}</span>
          </div>
        ))}
        <span className="tw-shot-count">
          {shots.length}/{MAX_SHOTS}
        </span>
      </div>

      {preview ? (
        <div
          className="tw-preview"
          role="presentation"
          onClick={() => setPreview(null)}
          title="click to close"
        >
          <img src={preview.dataUrl} alt="screenshot, full size" />
        </div>
      ) : null}
    </>
  );
}
