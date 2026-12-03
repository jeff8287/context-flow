// What a line of a talk is read for besides its plain words: code, math, bold, pictures and links. Kept apart from
// the page, so that what is taken for math can be tried (test/inline.test.ts).
// A dollar sign is taken to open or close math only as Pandoc and GitHub take it: the one that opens is followed by
// something that is not a space, and the one that closes follows something that is not a space. Further, the one that
// opens follows no Latin letter, digit or underscore and the one that closes is followed by none, so that prices and shell variables
// ($5 and $10, $HOME/$USER, US$5) stay words.

const TICK = String.fromCharCode(96);
const CODE = TICK + "[^" + TICK + "\\n]+" + TICK;
const DISPLAY = "\\$\\$[^\\n]+?\\$\\$";
const DOLLAR = "(?<![\\\\$\\w])\\$(?=[^\\s$])(?:\\\\.|[^$\\\\\\n])*?(?:\\\\.|[^\\s$\\\\])\\$(?![$\\w])";
const PAREN = "\\\\\\([^\\n]*?\\\\\\)";
const BOLD = "\\*\\*[^*\\n]+\\*\\*";
const PICTURE = "!\\[[^\\]]*\\]\\([^)]*\\)";
const LINK = "\\[[^\\]]+\\]\\([^)]+\\)";

/** One match for each of these, in this order of groups: 1 code, 2 $$math$$ on one line, 3 $math$, 4 \(math\),
 *  5 bold, 6 a picture, 7 a link. */
export const INLINE = new RegExp([CODE, DISPLAY, DOLLAR, PAREN, BOLD, PICTURE, LINK].map((one) => "(" + one + ")").join("|"), "g");
