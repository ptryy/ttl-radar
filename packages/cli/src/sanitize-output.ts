// Last line of defence for everything the CLI prints. Argument errors, parser
// messages, SDK errors and RPC text all pass through here.

// A Stellar secret key: S, then 55 base32 characters.
const SECRET_KEY = /S[A-Z2-7]{55}/g;
// Control characters, including ESC, which starts terminal commands, and CR,
// which can overwrite a line. Newline and tab stay.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export function sanitizeOutput(text: string): string {
  return text.replace(SECRET_KEY, "[redacted]").replace(CONTROL, "?");
}
