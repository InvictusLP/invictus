/** The text compared in search: Unicode compatibility composition (NFKC). The stored text stays raw. */
export function searchText(text: string): string {
  return text.normalize('NFKC');
}
