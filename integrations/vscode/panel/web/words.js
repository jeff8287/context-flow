// Made from packages/web/src/words.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// What kinds of things are called, on the screen and in the Orca and Herdr plugins alike: integrations/sync.mjs copies
// this file, with its types taken out, into each plugin.
                                                              

export const KIND = { prompt: "지시", answer: "답변", change: "변경" }         ;
export const CLIENT = { codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", antigravity: "Gemini 앱", agy: "agy CLI", orca: "Orca 채팅" }         ;
/** A link's kind in a word, for the label on its line. */
export const LINK                           = { fork: "갈라짐", spawn: "새로 만듦", subagent: "서브에이전트", side: "곁가지", import: "가져옴", handoff: "넘기기", transfer: "전달", read: "읽음", paste: "붙여넣기" };
/** What a link that carried a whole conversation took along. */
export const STANDS                                    = { fork: "갈라져 나올 때까지의 대화 전체", spawn: "새 세션을 만들며 건넨 요청", import: "가져와 이어 쓴 대화 전체", handoff: "Orca에서 넘겨받은 대화 전체(기록 파일)" };
/** Whether a link is of a piece of text (and not of a whole conversation). */
export const ofText = (link      ) => link.kind === "transfer" || link.kind === "paste";
