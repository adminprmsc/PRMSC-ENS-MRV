/** Compare dotted versions ("6.10" > "6.9"). False if either isn't numeric. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string) => {
    const s = v.trim().replace(/^v/i, '');
    return /^\d+(\.\d+)*$/.test(s) ? s.split('.').map(Number) : null;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}
