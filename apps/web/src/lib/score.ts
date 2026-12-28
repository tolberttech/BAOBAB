/** Letters must appear in order. Matches in the name, at the start of words and close together come first. */
export function score(text: string, search: string): number {
  if (!search) return 1;
  const hay = text.toLowerCase(), needle = search.toLowerCase().replace(/\s/g, ''), name = hay.lastIndexOf('/') + 1;
  const whole = hay.indexOf(needle, name);
  if (whole >= 0) return 1000 - (whole - name) - hay.length / 100;
  let at = -1, total = 0;
  for (const c of needle) {
    const next = hay.indexOf(c, at + 1);
    if (next < 0) return 0;
    total += next === at + 1 ? 8 : /[/._\s-]/.test(hay[next - 1] ?? '/') ? 6 : 1;
    if (next >= name) total += 2;
    at = next;
  }
  return total - hay.length / 100 + 10;
}
