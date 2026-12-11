/** The API's per-file upload limit (NegotiationController / EmlParser: 25 MB). Checked in
 *  the browser first so a big file fails in a second with a clear message instead of after
 *  a long upload. */
export const MAX_UPLOAD_MB = 25
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024

export function tooLargeMessage(file: File): string | null {
  if (file.size <= MAX_UPLOAD_BYTES) return null
  const mb = (file.size / (1024 * 1024)).toFixed(1)
  return `That file is ${mb} MB — the limit is ${MAX_UPLOAD_MB} MB. Compress it or split it and try again.`
}

/** A best-effort "is this an email file" check by name/type — the preview then checks the
 *  headers, and the server's parse is the final word. */
export function looksLikeEmlName(file: File): boolean {
  return /\.eml$/i.test(file.name) || file.type === 'message/rfc822'
}

/** A PDF by name or type (an insurer's letter attached to an email — owner 2026-12-07). The
 *  server checks the bytes and reads the text layer; a scan is refused there. */
export function looksLikePdfName(file: File): boolean {
  return /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
}

/** A file picked for the Negotiation tab's upload: an email, a PDF letter, or one that can't go in. */
export type PickedFile =
  | { file: File; kind: 'eml'; preview: import('@/utils/emlHeaders').EmlPreview; note?: undefined }
  | { file: File; kind: 'pdf'; preview?: undefined; note?: undefined }
  | { file: File; kind: 'bad'; note: string; preview?: undefined }
