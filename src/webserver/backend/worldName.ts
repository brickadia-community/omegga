// shared with the frontend, which checks a name before it sends one

/**
 * What a console command can't hold in a quoted argument: the quote that ends
 * it, and the line breaks and control characters that could end the command.
 */
const UNQUOTABLE = /["\p{Cc}\u2028\u2029]/u;

/** Why a world can't have this name, or null when it can. */
export function worldNameError(name: string): string | null {
  if (UNQUOTABLE.test(name))
    return 'World names cannot have double quotes, line breaks, or other control characters';
  // folders are fine, but not a way out of the worlds folder
  if (/^([\\/]|[a-z]:)/i.test(name) || name.split(/[\\/]/).includes('..'))
    return 'World names cannot lead out of the worlds folder';
  return null;
}
