import type { ReactNode } from 'react';

export interface IconProps {
  size?: 14 | 16 | 17;
  className?: string;
}

function Svg({
  size = 17,
  className = '',
  children,
}: IconProps & { children: ReactNode }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconClose({ size = 17, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Svg>
  );
}

export function IconCamera({ size = 17, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.4" />
    </Svg>
  );
}

export function IconCrop({ size = 17, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M7 3v14h14M3 7h14v14" />
    </Svg>
  );
}

export function IconPlus({ size = 17, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function IconTab({ size = 16, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <rect width="18" height="14" x="3" y="5" rx="2" />
      <path d="M3 9h18M9 5v4" />
    </Svg>
  );
}

export function IconBulb({ size = 16, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
      <path d="M9 18h6M10 22h4" />
    </Svg>
  );
}

export function IconUpload({ size = 16, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" x2="12" y1="3" y2="15" />
    </Svg>
  );
}

export function IconTrash({ size = 16, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </Svg>
  );
}

export function IconChevronRight({ size = 14, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="m9 18 6-6-6-6" />
    </Svg>
  );
}

export function IconCheck({ size = 14, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <path d="M20 6 9 17l-5-5" />
    </Svg>
  );
}

export function IconCopy({ size = 14, className }: IconProps): JSX.Element {
  return (
    <Svg size={size} className={className}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </Svg>
  );
}
