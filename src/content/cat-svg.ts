// Exact inline SVG drawing copied from .scratch/cat.svg (logo.png redraw),
// split into two identically framed layers (body vs paws) so the body mask can
// clip strictly at the top edge of the field while the paws grip 8px lower.
// No ids (classes only), no c2pa metadata, light outline always present.

const SVG_NS = 'http://www.w3.org/2000/svg';

const WHISKERS_D =
  'M98 590C170 566 260 580 338 618M112 670C170 636 250 628 328 650M1158 590C1086 566 996 580 918 618M1144 670C1086 636 1006 628 928 650';
const HEAD_OUTLINE_D =
  'M300 672L318 656C330 636 339 612 343 590C338 500 340 430 352 388C361 366 385 362 408 373C452 396 492 436 530 479Q628 453 726 479C764 436 804 396 848 373C871 362 895 366 904 388C916 430 918 500 913 590C917 612 926 636 938 656L956 672';
const HEAD_D =
  'M343 590C338 500 340 430 352 388C361 366 385 362 408 373C452 396 492 436 530 479Q628 453 726 479C764 436 804 396 848 373C871 362 895 366 904 388C916 430 918 500 913 590C917 612 926 636 938 656L1000 714H256L318 656C330 636 339 612 343 590Z';
const EYES_WHITE_D =
  'M410 598C426 580 458 571 490 572C534 576 564 610 573 650C546 667 512 671 482 667C444 656 420 630 410 598ZM846 606C830 588 798 578 766 578C722 581 686 610 667 648C690 664 716 670 742 669C790 666 830 640 846 606Z';
const PUPILS_D =
  'M501 582C513 590 520 608 520 626C520 644 512 660 501 668C490 660 483 644 483 626C483 608 490 590 501 582ZM765 582C777 590 784 608 784 626C784 644 774 660 763 667C752 660 746 644 747 626C747 608 754 590 765 582Z';
const SPARKS_D = 'M994 494L1024 444M1035 520L1081 488';
const PAW_LEFT_D =
  'M243 712C243 678 282 655 331 655C380 655 419 678 419 712C419 748 402 774 376 773C366 773 360 770 354 766C345 782 317 782 308 766C302 770 296 773 286 773C260 774 243 748 243 712Z';
const PAW_LEFT_TOES_D = 'M308 728V752M354 728V752';
const PAW_RIGHT_D =
  'M837 712C837 678 876 655 925 655C974 655 1013 678 1013 712C1013 748 996 774 970 773C960 773 954 770 948 766C939 782 911 782 902 766C896 770 890 773 880 773C854 774 837 748 837 712Z';
const PAW_RIGHT_TOES_D = 'M902 728V752M948 728V752';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function makeRootSvg(className: string, width: number, height: number): SVGSVGElement {
  return svgEl('svg', {
    viewBox: '70 340 1116 458',
    width: String(width),
    height: String(height),
    'aria-hidden': 'true',
    focusable: 'false',
    class: className,
  });
}

function appendBodyLayers(svg: SVGSVGElement, accent: string): void {
  const outline = svgEl('g', {
    class: 'tw-cat-outline',
    fill: 'none',
    stroke: '#ffffff',
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
  });
  outline.append(
    svgEl('path', { 'stroke-width': '52', d: WHISKERS_D }),
    svgEl('path', { 'stroke-width': '36', 'stroke-linecap': 'butt', d: HEAD_OUTLINE_D }),
  );

  const whiskers = svgEl('path', {
    class: 'tw-cat-whiskers',
    fill: 'none',
    stroke: '#111111',
    'stroke-width': '22',
    'stroke-linecap': 'round',
    d: WHISKERS_D,
  });

  const head = svgEl('path', { class: 'tw-cat-head', fill: '#111111', d: HEAD_D });

  const eyes = svgEl('g', { class: 'tw-cat-eyes' });
  eyes.append(
    svgEl('path', { fill: '#ffffff', d: EYES_WHITE_D }),
    svgEl('path', { fill: '#111111', d: PUPILS_D }),
  );

  const sparks = svgEl('g', {
    class: 'tw-cat-sparks',
    fill: 'none',
    stroke: accent,
    'stroke-width': '34',
    'stroke-linecap': 'round',
  });
  sparks.append(svgEl('path', { d: SPARKS_D }));

  svg.append(outline, whiskers, head, eyes, sparks);
}

function appendPawsLayers(svg: SVGSVGElement): void {
  const pawLeft = svgEl('g', { class: 'tw-cat-paw-left' });
  pawLeft.append(
    svgEl('path', {
      class: 'tw-cat-paw-outline',
      fill: 'none',
      stroke: '#ffffff',
      'stroke-width': '36',
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      d: PAW_LEFT_D,
    }),
    svgEl('path', { fill: '#111111', d: PAW_LEFT_D }),
    svgEl('path', {
      fill: 'none',
      stroke: '#5a5a5e',
      'stroke-width': '13',
      'stroke-linecap': 'round',
      d: PAW_LEFT_TOES_D,
    }),
  );

  // Right paw carries its own white outline so the rim moves with it during the paw tap.
  const pawRight = svgEl('g', { class: 'tw-cat-paw-right' });
  pawRight.append(
    svgEl('path', {
      class: 'tw-cat-paw-outline',
      fill: 'none',
      stroke: '#ffffff',
      'stroke-width': '36',
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      d: PAW_RIGHT_D,
    }),
    svgEl('path', { fill: '#111111', d: PAW_RIGHT_D }),
    svgEl('path', {
      fill: 'none',
      stroke: '#5a5a5e',
      'stroke-width': '13',
      'stroke-linecap': 'round',
      d: PAW_RIGHT_TOES_D,
    }),
  );

  svg.append(pawLeft, pawRight);
}

/** Body layer (head, ears, eyes, whiskers, sparks + outline) for strict top-edge clipping. */
export function createCatBodySvg(options: { accent: string; width?: number; height?: number }): SVGSVGElement {
  const svg = makeRootSvg('tw-cat-svg tw-cat-body-svg', options.width ?? 78, options.height ?? 32);
  appendBodyLayers(svg, options.accent);
  return svg;
}

/** Paws layer (both paws + their outlines) for the 8px gripping overhang mask. */
export function createCatPawsSvg(options?: { width?: number; height?: number }): SVGSVGElement {
  const svg = makeRootSvg('tw-cat-svg tw-cat-paws-svg', options?.width ?? 78, options?.height ?? 32);
  appendPawsLayers(svg);
  return svg;
}

/** Combined single-SVG cat (used for the small remember-bubble icon). */
export function createCatSvg(options: { accent: string; width?: number; height?: number }): SVGSVGElement {
  const svg = makeRootSvg('tw-cat-svg', options.width ?? 78, options.height ?? 32);
  appendBodyLayers(svg, options.accent);
  appendPawsLayers(svg);
  return svg;
}
