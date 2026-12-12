// Replace the captured secret value of each pattern with [REDACTED:<name>].
// Each regex has one capture group holding the value; the surrounding match text is kept.
export function redact(text, patterns) {
  let out = String(text);
  for (const { name, regex } of patterns) {
    const re = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
    out = out.replace(re, (m, value) => {
      if (typeof value !== "string" || value === "") return `[REDACTED:${name}]`;
      // The value is the capture, which sits at the end of the match text in practice; if the same
      // string also appears earlier (say in the key name), the last occurrence is the captured one.
      const at = m.lastIndexOf(value);
      return m.slice(0, at) + `[REDACTED:${name}]` + m.slice(at + value.length);
    });
  }
  return out;
}

// Redact one free-text string. Text copied from JSON can carry escaped slashes (`\/`), which split a
// credential so a pattern stops early; when the string has them, match against the unescaped form.
// If nothing matched, the original string is returned unchanged.
export function redactString(text, patterns) {
  if (typeof text !== "string" || !patterns.length) return text;
  const plain = text.includes("\\/") ? text.replaceAll("\\/", "/") : text;
  const out = redact(plain, patterns);
  return out === plain ? text : out;
}

// Redact every string inside a JSON-shaped value (keys and leaves), recursing into objects and
// arrays. Redaction never runs on serialized JSON, so it cannot eat an escape and corrupt the record.
export function redactValue(value, patterns) {
  if (typeof value === "string") return redactString(value, patterns);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, patterns));
  if (value && typeof value === "object") {
    const out = {};
    // defineProperty, not assignment: a "__proto__" key from JSON is data and must not hit the prototype setter.
    for (const [k, v] of Object.entries(value)) {
      Object.defineProperty(out, redactString(k, patterns), { value: redactValue(v, patterns), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

/**
 * The one decoder of a redaction pattern file: a JSON array of { name, regex, flags? } (flags
 * default "g"), compiled. Used by the ledger CLI's --redact and by redact-file. Its errors never
 * echo the file's content.
 * @param {string} text @returns {{ name: string, regex: RegExp }[]}
 */
export function parsePatterns(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SyntaxError("--redact is not a valid JSON array of { name, regex, flags }");
  }
  if (!Array.isArray(raw)) throw new SyntaxError("--redact is not a valid JSON array of { name, regex, flags }");
  return raw.map((p, i) => {
    if (typeof p?.name !== "string" || typeof p?.regex !== "string" || (p.flags !== undefined && typeof p.flags !== "string")) {
      throw new SyntaxError(`--redact entry ${i} is not { name, regex, flags }`);
    }
    try {
      return { name: p.name, regex: new RegExp(p.regex, p.flags ?? "g") };
    } catch {
      throw new SyntaxError(`--redact entry ${i} has an invalid regex or flags`);
    }
  });
}

export function defaultPatterns() {
  return [
    { name: "jwt", regex: /\b(eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,})\b/g },
    { name: "url-key", regex: /[?&](?:key|api[_-]?key|token|sig|code)=([^&\s"']+)/gi },
    { name: "password", regex: /(?:password|pwd)\s*=\s*([^;\s"']+)/gi },
  ];
}
