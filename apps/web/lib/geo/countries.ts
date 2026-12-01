let cached: { code: string; name: string }[] | null = null;

/** Every ISO-3166 region the runtime knows, sorted by name. */
export function listCountries(): { code: string; name: string }[] {
  if (cached) return cached;
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const out: { code: string; name: string }[] = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      let name: string | undefined;
      try {
        name = names.of(code);
      } catch {
        continue;
      }
      if (name && name !== code && name !== 'Unknown Region') out.push({ code, name });
    }
  }
  cached = out.sort((x, y) => x.name.localeCompare(y.name));
  return cached;
}
