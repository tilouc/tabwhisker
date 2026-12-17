import type { ReactNode } from 'react';

export function SettingsSection({
  id,
  title,
  action,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <section data-settings-section={id} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h2 className="m-0 text-xs font-medium text-muted">{title}</h2>
        {action}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-elevated">
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  label,
  description,
  htmlFor,
  control,
  children,
  className = '',
  dataAttr,
}: {
  label?: string;
  description?: string;
  htmlFor?: string;
  control?: ReactNode;
  children?: ReactNode;
  className?: string;
  dataAttr?: Record<string, string>;
}): JSX.Element {
  return (
    <div
      className={`flex flex-col gap-2 px-3 py-2.5 transition-colors duration-[120ms] hover:bg-elevated-hover ${className}`.trim()}
      {...(dataAttr ?? {})}
    >
      {label || control ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          {label ? (
            <div className="min-w-0 flex-1">
              {htmlFor ? (
                <label htmlFor={htmlFor} className="block cursor-pointer text-xs font-medium text-foreground">
                  {label}
                </label>
              ) : (
                <div className="text-xs font-medium text-foreground">{label}</div>
              )}
              {description ? (
                <p className="m-0 mt-0.5 text-2xs leading-snug text-subtle">{description}</p>
              ) : null}
            </div>
          ) : null}
          {control ? <div className="flex max-w-full shrink-0 items-center gap-1.5">{control}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

