export const MAX_SELECTION_LENGTH = 128 * 1024

export function clipSelection(text, limit) {
  if (text.length <= limit) return text

  // A non-BMP code point at the last available unit would be cut in half.
  const splitsCodePoint = text.codePointAt(limit - 1) > 0xffff
  return text.slice(0, splitsCodePoint ? limit - 1 : limit)
}
