// Mounts the exact on-page cat SVG (split body/paws layers) from cat-svg.ts
// on top of the window composer box and the first-open divider.

import { useEffect, useRef } from 'react';
import { createCatBodySvg, createCatPawsSvg } from '~/content/cat-svg';
import { catSparksColor } from '~/shared/shortcuts';

export function CatMark({
  accent,
  tap = false,
  wait = false,
}: {
  accent: string;
  tap?: boolean;
  wait?: boolean;
}): JSX.Element {
  const bodyRef = useRef<HTMLDivElement>(null);
  const pawsRef = useRef<HTMLDivElement>(null);
  const sparks = catSparksColor(accent);

  useEffect(() => {
    const bodyEl = bodyRef.current;
    if (!bodyEl) return;
    bodyEl.replaceChildren(createCatBodySvg({ accent: sparks, width: 78, height: 32 }));
  }, [sparks]);

  useEffect(() => {
    const pawsEl = pawsRef.current;
    if (!pawsEl) return;
    pawsEl.replaceChildren(createCatPawsSvg({ width: 78, height: 32 }));
  }, []);

  const cls = `puss${tap ? ' tap' : ''}${wait ? ' wait' : ''}`;
  return (
    <div className={cls} aria-hidden="true">
      <div className="b" ref={bodyRef} />
      <div className="p" ref={pawsRef} />
    </div>
  );
}
