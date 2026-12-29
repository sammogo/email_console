/**
 * Turns line breaks and other invisible control characters into one space, and removes the spaces
 * at both ends. A text of only such characters becomes empty.
 */
export const oneLine = (text: string): string =>
  text.replace(/[\s\p{Cc}]+/gu, (gap) => (/[\p{Cc}\u2028\u2029]/u.test(gap) ? ' ' : gap)).trim();
