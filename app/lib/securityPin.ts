/** The "Security pin" row on a payment receipt. Display only — nothing in the app ever checks
 *  a pin back, so this is about producing and tidying a short digit string, not about secrets.
 *
 *  Pins are strings, never numbers: "0417" is a valid pin and Number() would eat the zero. */

/** How many digits a pin may have. The admin Send form caps its input at the same number. */
export const SECURITY_PIN_MAX_DIGITS = 4;

/** Keeps only digits and trims to the maximum length, so a pasted "pin: 04-17" becomes "0417".
 *  Returns undefined for anything with no digits in it at all, which is what the renderers
 *  want — an absent value hides the row rather than printing an empty one. */
export function normalizeSecurityPin(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  const digits = String(input).replace(/\D/g, '').slice(0, SECURITY_PIN_MAX_DIGITS);
  return digits.length > 0 ? digits : undefined;
}

/** A fresh pin for sends where no operator types one (order resends, bulk). Always the full
 *  width, zero-padded, so every generated pin looks alike.
 *
 *  crypto.getRandomValues rather than Math.random: both are fine for a display value, but the
 *  Workers runtime has crypto globally and it costs nothing to use it. Values at or above the
 *  largest whole multiple of the range are redrawn, otherwise the low pins would come up
 *  slightly more often than the high ones. */
export function generateSecurityPin(): string {
  const range = 10 ** SECURITY_PIN_MAX_DIGITS;
  const limit = Math.floor(0x10000 / range) * range;
  const buf = new Uint16Array(1);
  let n: number;
  do {
    crypto.getRandomValues(buf);
    n = buf[0];
  } while (n >= limit);
  return String(n % range).padStart(SECURITY_PIN_MAX_DIGITS, '0');
}
