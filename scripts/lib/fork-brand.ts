/**
 * Shows this fork's name in built clients. The source keeps upstream's "T3 Code", so upstream
 * merges stay clean and translation keys, which hash the source text, still match.
 *
 * Kept as is: upstream's own name, and text that other versions or machines compare against.
 */
const UPSTREAM_NAME =
  /(?<![Oo]fficial |original project, |Written by |Added by )T3([ -])Code(?! \((?:Alpha|Dev)\)| · (?!v)| link\b)/g;

export const applyForkBrand = (text: string) => text.replace(UPSTREAM_NAME, "M3$1Code");

/** Same-length swaps, so source maps stay valid. */
export const forkBrandPlugin = {
  name: "t3code:fork-brand",
  renderChunk: (code: string) => ({ code: applyForkBrand(code), map: null }),
};
