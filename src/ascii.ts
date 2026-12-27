/** C0 controls are U+0000 through U+001F. */
export function hasC0Control(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 32) return true;
  }
  return false;
}

export function hasAsciiControl(value: string): boolean {
  return hasC0Control(value) || value.includes("\x7f");
}
