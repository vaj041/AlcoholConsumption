function canonicalDecimal(value: string): string | null {
  if (value.length > 1024) return null;
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? '';
  let digits = `${match[2] ?? ''}${fraction}`.replace(/^0+/, '');
  if (!digits) return '0';
  const exponent = Number(match[5] ?? '0') - fraction.length;
  if (!Number.isSafeInteger(exponent)) return null;
  const withoutTrailingZeros = digits.replace(/0+$/, '');
  const scale = exponent + digits.length - withoutTrailingZeros.length;
  if (!Number.isSafeInteger(scale)) return null;
  digits = withoutTrailingZeros;
  return `${match[1] === '-' ? '-' : ''}${digits}e${scale}`;
}

export function parseExactDecimal(value: string): number | null {
  const canonical = canonicalDecimal(value);
  const parsed = Number(value);
  return canonical !== null && Number.isFinite(parsed) && canonical === canonicalDecimal(String(parsed))
    ? parsed : null;
}
