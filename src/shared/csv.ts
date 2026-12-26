export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) =>
      row
        .map((raw) => {
          const clean = String(raw ?? '').replace(/\r?\n/g, ' ').trim();
          const safe = /^[=+@\t\r]|^-(?![0-9.])/.test(clean) ? `'${clean}` : clean;
          return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\n');
}
