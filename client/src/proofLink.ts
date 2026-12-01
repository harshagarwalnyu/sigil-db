export function proofLink(token: string): string {
  return `/verify#t=${encodeURIComponent(token)}`;
}

export function readProofToken(hash: string): string {
  return new URLSearchParams(hash.slice(1)).get("t") ?? "";
}

// The form accepts a share link or a token copied on its own.
export function parseProofInput(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim(), "https://sigil.invalid/");
  } catch {
    return "";
  }
  const token = readProofToken(url.hash);
  if (token) return token;
  if (/^\/verify\/?$/i.test(url.pathname)) return "";

  // Legacy links and pasted tokens may use percent encoding.
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
