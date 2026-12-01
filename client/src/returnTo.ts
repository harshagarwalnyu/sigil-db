export function validateReturnTo(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }

  const base = "https://sigil.invalid";
  const url = new URL(value, base);
  return url.origin === base && !url.pathname.startsWith("//") ? value : null;
}

export function signInPath(location: { pathname: string; search: string; hash: string }): string {
  const returnTo = validateReturnTo(location.pathname + location.search + location.hash);
  return returnTo ? `/login?${new URLSearchParams({ returnTo })}` : "/login";
}
