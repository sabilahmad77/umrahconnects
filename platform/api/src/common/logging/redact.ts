const RULES: [RegExp, string][] = [
  // One-time links and signed URLs: the parameter's value is the credential.
  [/([?&#](?:token|ticket|code|state|signature|sig|key|X-Amz-[\w-]+)=)[^&\s"'<>]+/gi, '$1[hidden]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [hidden]'],
  [/\beyJ[\w-]{5,}\.[\w-]{8,}\.[\w-]*/g, '[token]'],
  [/\b(?:sk|rk|pk|whsec)_\w{6,}/g, '[key]'],
  // user:password@host in a connection string.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[hidden]@'],
  // PostgreSQL's own error details: Key (email)=(…), Failing row contains (…).
  [/(Key \([^)]*\)=)\(.*?\)(?= |$)/gm, '$1([hidden])'],
  [/(Failing row contains )\(.*\)/g, '$1([hidden])'],
  [/[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu, '[email]'],
  [/(?<![\w.])\+\d(?:[ ().-]?\d){7,14}\b/g, '[phone]'],
];

/**
 * Removes personal data and credentials from text on its way into the log. Error messages quote
 * whatever the failing service was given (an SMTP server repeats the recipient, PostgreSQL the row),
 * so this applies to every line rather than relying on each caller.
 */
export function redactText(text: string): string {
  return RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
