/**
 * The rule for a driver's name — the one the backend enforces on create and
 * edit (FAQ-4). A driver named `<img src=x onerror=…>` was once saved; every
 * place that shows a name escapes it, and this keeps such a name from being
 * stored at all.
 *
 *   - no `<` or `>`;
 *   - no control or format characters (Unicode Cc and Cf: line breaks, tabs,
 *     zero-width and direction marks, …);
 *   - 1 to 100 characters after trimming.
 *
 * Any script is fine, and so are apostrophes, hyphens and dots: "O'Connor",
 * "عبد الله", "Jean-Luc", "St. John".
 *
 * The backend remains the authority; its 422 lands on the same field.
 */

export const DRIVER_NAME_MAX_LENGTH = 100;

/** Whitespace and invisible characters at either end. */
const NAME_EDGES = /^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu;

/**
 * The name as it is checked and sent: trimmed of whitespace and of the
 * invisible characters copied text carries at its ends (a direction mark after
 * an Arabic name, a zero-width space). Nobody typed those, and nobody can see
 * them to remove them. Inside the name nothing is changed: an invisible
 * character there is refused, see {@link driverNameIssue}.
 */
export function cleanDriverName(raw: string): string {
  return raw.replace(NAME_EDGES, '');
}

/**
 * - `required`: nothing left after trimming.
 * - `markup`:   contains `<` or `>`.
 * - `hidden`:   contains a control or format character.
 * - `too_long`: over {@link DRIVER_NAME_MAX_LENGTH} characters.
 */
export type DriverNameIssue = 'required' | 'markup' | 'hidden' | 'too_long';

/** What is wrong with a name, or **null** when it passes. */
export function driverNameIssue(raw: string): DriverNameIssue | null {
  const name = cleanDriverName(raw);
  if (!name) return 'required';
  if (/[<>]/.test(name)) return 'markup';
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return 'hidden';
  // Counted in characters, not UTF-16 units, as the backend counts them.
  if (Array.from(name).length > DRIVER_NAME_MAX_LENGTH) return 'too_long';
  return null;
}
