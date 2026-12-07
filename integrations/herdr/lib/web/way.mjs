// Made from packages/web/src/way.ts by integrations/sync.mjs, with its types taken out. Change that file and run the script, not this copy.
// The way of a piece, read downwards: where its text first appeared, the piece itself, and where it went. A stop is a
// place in a session's talk; between two stops, a hop says how the text got from the one to the other. The pane draws
// it (chat.ts drawTrace), and the Orca and Herdr plugins list it from the same rows: integrations/sync.mjs copies this
// file into each. Nothing of the page in here, so that it can be tried without one (test/way.test.ts).
                                                                                          
                                       
import { KIND, LINK, ofText, STANDS } from "./words.mjs";

/** The stops of a way that lie in what a session said and then left behind (they are in no snapshot): what each is,
 *  and when it was said (/api/trace). */
                                                                  
/** A piece followed: what /api/trace said of it. */
                                                                                      

                       
             
                    
                  
             
                                                                               
               
                                                            
              
                                                                          
               
                                                                                          
                
                                  
                
                                                                                                        
                         
 

                      
              
                                                               
                
                
                                                          
                 
                  
                                                                                                   
                
 

                                

/** The stretch of the item a link left from, and of the one it came into, with the parts a paste matched. */
export const fromSpan = (link      )                   => (link.from.start !== undefined && link.from.end !== undefined ? { start: link.from.start, end: link.from.end, parts: link.parts?.map((part) => part.from) } : undefined);
export const toSpan = (link      )                   => (link.to.start !== undefined && link.to.end !== undefined ? { start: link.to.start, end: link.to.end, parts: link.parts?.map((part) => part.to) } : undefined);
/** What went along a link: the text of a piece or a paste, or what a whole conversation stands for. */
const carried = (link      ) => (ofText(link) ? link.excerpt ?? "" : STANDS[link.kind] ?? "");

/** A stop that is a session of a project not on the map, said in words. */
export const farNote = (far                               ) => "프로젝트 " + (far.projectName || "다른 곳") + " · 지도에 없음";

/** The rows of a way, read downwards: the furthest back first, the piece, and then each place it went, set in under the
 *  place it went from. heads: the items of the snapshot, by id. selfAt: when the piece was said, if its item is in
 *  neither the snapshot nor what was left behind (the time of its session's last record). */
export function wayOf(trace       , heads                       , selfAt        )           {
  const where = (itemId         ) => {
    const item = itemId ? heads.get(itemId) : undefined;
    if (item) return KIND[item.kind] + (item.kind === "change" && item.path ? " · " + item.path.split("/").pop() : "");
    // a stop in what its session said and then left behind: it is in no snapshot, and the way says what it is
    const behind = itemId ? trace.left?.[itemId] : undefined;
    return behind ? KIND[behind.kind] + " · 고치거나 되감기 전의 말" : "";
  };
  const hop = (step           , depth        )      => {
    const link = step.link;
    const words = link.kind === "paste" ? "붙여넣기 흔적 · " + (link.chars ?? 0).toLocaleString() + "자 같음" : link.kind === "transfer" ? "조각으로 보냄" + (step.far ? " · 프로젝트 사이" : "") : LINK[link.kind];
    // what came from off the map has no colour here
    return { stop: false, words, depth, found: link.grade === "paste", onward: step.dir === "onward", from: step.far && step.dir === "back" ? undefined : link.from.sessionId };
  };
  const rows           = [];
  const back = trace.steps.filter((step) => step.dir === "back").reverse(); // the furthest back first
  back.forEach((step, at) => {
    const link = step.link;
    rows.push({ stop: true, sessionId: link.from.sessionId, itemId: link.from.itemId, at: link.from.at, text: carried(link), span: fromSpan(link), note: (at === 0 ? "처음 나온 곳 · " : "") + where(link.from.itemId), depth: 0, self: false, far: step.far }, hop(step, 0));
  });
  const piece = trace.piece;
  rows.push({ stop: true, sessionId: piece.sessionId, itemId: piece.itemId, at: heads.get(piece.itemId)?.at ?? trace.left?.[piece.itemId]?.at ?? selfAt, text: trace.text, span: { start: piece.start, end: piece.end }, note: "따라가는 조각 · " + where(piece.itemId), depth: 0, self: true });
  for (const step of trace.steps.filter((one) => one.dir === "onward")) {
    const link = step.link;
    rows.push(hop(step, step.depth - 1), { stop: true, sessionId: link.to.sessionId, itemId: link.to.itemId, at: link.to.at, text: carried(link), span: toSpan(link), note: where(link.to.itemId) || "세션을 시작하며", depth: step.depth, self: false, far: step.far });
  }
  return rows;
}
