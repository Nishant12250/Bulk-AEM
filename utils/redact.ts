const HIDDEN = 'REDACTED';

const SENSITIVE_NAME =
  /(token|secret|passw|pwd|credential|signature|session|saml|jwt|apikey|auth)|(^|[-_.])(sig|key|sid|code|state|pass|user|username|email|policy)$/i;

/** Long random-looking values are hidden even when the parameter name looks harmless. */
const SENSITIVE_VALUE = /^(eyJ[\w-]+\..*|(?=.*\d)(?=.*[a-z])[\w+/=-]{40,})$/i;

/**
 * Hides credentials, tokens and session ids in a URL. It edits the text directly,
 * so Dynamic Media parameters such as $preset$ or wid=800 keep their exact form.
 */
export function redactUrl(url: string): string {
  if (/^(data|blob):/i.test(url)) return url;
  const cleaned = url
    .replace(/^([a-z][\w+.-]*:\/\/)[^/?#]*@/i, `$1${HIDDEN}@`)
    .replace(/;(jsessionid|sessionid|sid)=[^/?#;]*/gi, `;$1=${HIDDEN}`);

  const start = cleaned.search(/[?#]/);
  if (start === -1) return cleaned;
  const parameters = cleaned
    .slice(start)
    .replace(/([?&#;])([^=&#;?]+)=([^&#]*)/g, (whole, mark: string, name: string, value: string) =>
      SENSITIVE_NAME.test(safeDecode(name)) || SENSITIVE_VALUE.test(safeDecode(value))
        ? `${mark}${name}=${HIDDEN}`
        : whole,
    );
  return cleaned.slice(0, start) + parameters;
}

/** Applies the same rule to every URL inside a longer message. */
export function redactText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, redactUrl);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
