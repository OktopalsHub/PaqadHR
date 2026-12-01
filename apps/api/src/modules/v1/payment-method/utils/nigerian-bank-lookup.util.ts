function uniqueCodes(codes: string[]): string[] {
  const out: string[] = [];
  for (const code of codes) {
    const trimmed = code.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/** Codes to try against Nomba lookup for a UI bank code. */
export function nombaBankCodesToTry(bankCode: string): string[] {
  return uniqueCodes([bankCode]);
}

export type BankListItem = {
  code: string;
  name: string;
  logoUrl?: string | null;
};

function normalizeBankName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/microfinancebank|mfb|bank|limited|ltd|plc/g, '');
}

/** Attach Nomba (or other) logos onto a primary bank list by code alias or name. */
export function mergeBankLogos(
  primary: BankListItem[],
  logoSources: BankListItem[],
): BankListItem[] {
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const source of logoSources) {
    const logo = source.logoUrl?.trim();
    if (!logo) continue;
    byCode.set(source.code.trim(), logo);
    byName.set(normalizeBankName(source.name), logo);
  }

  return primary.map((bank) => {
    if (bank.logoUrl?.trim()) return bank;
    const logo = byCode.get(bank.code.trim()) || byName.get(normalizeBankName(bank.name)) || null;
    return logo ? { ...bank, logoUrl: logo } : bank;
  });
}
