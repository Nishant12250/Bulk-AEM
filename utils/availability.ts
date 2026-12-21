/** Failures and unverified checks are grouped by these reasons in the report. */
export const FAILURE_REASONS = [
  'Incorrect Dynamic Media URL',
  'Broken image',
  'Image not found',
  'PDF not found',
  'Invalid PDF response',
  'HTTP error',
  'Authentication required',
  'Network error or timeout',
  'Missing or unresolved URL',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** Whether the asset really exists and works. This is separate from the check of its URL. */
export interface Availability {
  result: 'Available' | 'Not available' | 'Unverified' | 'Not checked';
  /** The address after redirects; empty when no separate request was made or no answer came. */
  finalUrl: string;
  httpStatus?: number;
  /** Set when the asset is not available or unverified. */
  category?: FailureReason;
  /** Explains the result; empty when there is nothing to explain. */
  reason: string;
}

/** What came back when an asset was requested. `start` holds only the first bytes, one character per byte. */
export type AssetResponse =
  | { kind: 'response'; finalUrl: string; status: number; contentType: string; start: string; signIn: boolean }
  | { kind: 'timeout'; seconds: number }
  | { kind: 'error'; reason: string };

/** The server may answer correctly a moment later, so these prove nothing about the asset. */
const TEMPORARY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export function isTemporary(response: AssetResponse): boolean {
  return response.kind !== 'response' || TEMPORARY_STATUS.has(response.status);
}

/** Decides from the real content of the answer, never from the URL or the HTTP status alone. */
export function judgeResponse(kind: 'image' | 'PDF', response: AssetResponse): Availability {
  if (response.kind !== 'response') {
    const reason =
      response.kind === 'timeout'
        ? `The ${kind} did not answer within ${response.seconds} seconds`
        : `The ${kind} could not be requested: ${response.reason}`;
    return { result: 'Unverified', category: 'Network error or timeout', finalUrl: '', reason };
  }

  const { finalUrl, status: httpStatus, start, contentType } = response;
  const answer = (result: Availability['result'], category: FailureReason, reason: string): Availability => ({
    result,
    category,
    finalUrl,
    httpStatus,
    reason,
  });
  const missing: FailureReason = kind === 'image' ? 'Image not found' : 'PDF not found';
  const invalid: FailureReason = kind === 'image' ? 'Broken image' : 'Invalid PDF response';

  if (response.signIn) {
    return answer('Unverified', 'Authentication required', `A sign-in page was returned instead of the ${kind}`);
  }
  const success = httpStatus >= 200 && httpStatus <= 299;
  const isText = /^(text\/|application\/(json|xml|xhtml))/i.test(contentType);
  const valid = kind === 'image' ? isImageData(start) : start.startsWith('%PDF-') && !isText;
  if (success && valid) return { result: 'Available', finalUrl, httpStatus, reason: '' };

  // Dynamic Media says "Image not found" for a missing file and "Unable to find image" (HTTP 403) for a missing image.
  const message = /image not found|unable to find image/i.exec(start)?.[0];
  if (message !== undefined) {
    return answer('Not available', missing, `HTTP status ${httpStatus}, and the response says "${message}"`);
  }
  if (httpStatus === 404 || httpStatus === 410) return answer('Not available', missing, `HTTP status ${httpStatus}`);
  if (httpStatus === 401 || httpStatus === 403) {
    return answer('Unverified', 'Authentication required', `HTTP status ${httpStatus}: access to the ${kind} was refused`);
  }
  if (TEMPORARY_STATUS.has(httpStatus)) {
    return answer('Unverified', 'HTTP error', `HTTP status ${httpStatus}: the server had a problem, so the ${kind} could not be checked`);
  }
  if (!success) return answer('Not available', 'HTTP error', `HTTP status ${httpStatus}`);

  if (start === '') return answer('Not available', invalid, `HTTP status ${httpStatus}, but the response is empty`);
  const isHtml = /html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(start);
  const content = isHtml ? 'an HTML page' : `"${contentType || 'unknown type'}" content`;
  const proof = kind === 'image' ? 'it has no image data' : 'it is not a PDF file that starts with %PDF-';
  return answer('Not available', invalid, `HTTP status ${httpStatus}, but the response is ${content}, not a valid ${kind} (${proof})`);
}

/** Recognises the image formats a browser can show by their first bytes. */
function isImageData(start: string): boolean {
  return (
    start.startsWith('\xff\xd8\xff') || // JPEG
    start.startsWith('\x89PNG\r\n\x1a\n') ||
    /^GIF8[79]a/.test(start) ||
    /^RIFF[\s\S]{4}WEBP/.test(start) ||
    /^[\s\S]{4}ftyp(avif|avis|mif1)/.test(start) ||
    start.startsWith('BM') ||
    start.startsWith('\x00\x00\x01\x00') || // ICO
    // An SVG is text: an optional declaration and comments, then <svg>. A web page that contains an <svg> is not one.
    (/<svg[\s>]/i.test(start) && !/<(!doctype\s+html|html|body)[\s>]/i.test(start))
  );
}
