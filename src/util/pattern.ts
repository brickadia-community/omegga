/** one UTF-16 unit as a regex escape, so no character has a special meaning */
const unit = (str: string, i: number) =>
  '\\u' + str.charCodeAt(i).toString(16).padStart(4, '0');

/**
 * Explode a string into a regex that finds its letters in order, with anything
 * between them: `ck` finds `cake`, and `tbp` finds `TheBlackParrot`.
 *
 * Each gap stops at the first letter it can (`a[^b]*b`, not `a.*b`), and only
 * the first `a` of the text may start a match. Taking the earliest letter
 * never rules a match out, and it leaves nothing to retry, so the time grows
 * with the text and not exponentially.
 */
export const explode = (str: string) => {
  const last = str.length - 1;
  let source = '';
  for (let i = 0; i <= last; i++) {
    const c = unit(str, i);
    if (i === 0) source = last > 0 ? `${c}(?<=^[^${c}]*${c})` : c;
    // the last gap runs to the last such letter, so a match covers them all
    else source += (i === last ? '[^]*' : `[^${c}]*`) + c;
  }
  return new RegExp(source, 'i');
};
