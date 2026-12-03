export const COUNTRY_CODES: Record<string, string> = {
  PK: '92', US: '1', CA: '1', GB: '44', AE: '971', SA: '966', IN: '91', AU: '61',
};

/** Digits only, with country code: 0300 1234567 in PK becomes 923001234567. */
export function normalizePhone(value: string | null | undefined, country?: string | null): string | null {
  if (!value) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0') && country && COUNTRY_CODES[country]) {
    digits = COUNTRY_CODES[country] + digits.slice(1);
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

const ROMAN_URDU = /\b(hai|hain|kya|kia|mujhe|chahiye|kitna|kitne|aap|ap|nahi|nahin|bhai|karna|banwana)\b/i;

export function detectLanguage(text: string | null | undefined): string | null {
  if (!text?.trim()) return null;
  if (/[؀-ۿ]/.test(text)) return /[ٹڈڑںھہےگچپژ]/.test(text) ? 'ur' : 'ar';
  return ROMAN_URDU.test(text) ? 'ur-Latn' : 'en';
}

export function preview(text: string | null | undefined, hasAttachment = false): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 140) : hasAttachment ? 'Attachment' : '';
}
