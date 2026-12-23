// The shapes every part agrees on. A reader of one client's records turns them into these; the screen and the
// plugin see nothing else. Changing a field here is changing the stored form.

/** antigravity: the Code Mode of the Gemini desktop app, shown as "Gemini 앱". agy: the CLI that comes with that app
 *  (agy), which keeps its conversations apart from the app's: shown as "agy CLI".
 *  orca: Orca desktop app structured chat sessions (agent-session-domain.db), shown as "Orca 채팅". */
export type Client = "codex" | "claude" | "gemini" | "antigravity" | "agy" | "orca";
/** The clients whose sessions this tool carries on. The sessions of the other (the Gemini app) are read here and carried on where they were begun. */
export type TalkingClient = "codex" | "claude" | "gemini" | "agy" | "orca";
/** The clients this tool also begins sessions of. */
export type StartingClient = "codex" | "claude" | "gemini" | "agy";
/** The clients a session of which this tool forks: to say a request of it again, to go on from one of its answers, or
 *  to have it summed up on a copy that is not kept. Gemini CLI and the agy CLI offer no way to fork a conversation. */
export type ForkingClient = "codex" | "claude";

/** A project as the Codex sidebar has it: a name and the folders it covers. A Claude Code or Gemini CLI session belongs by its folder. */
export interface Project {
  id: string;
  name: string;
  roots: string[];
  /** Folders under its own that are other projects': a session that works there is not this project's. Only a
   *  project found from the folders the sessions worked in has these (projects.ts); the screen is not told of them. */
  not?: string[];
  /** It is on the list only because a session was begun in its folder from the screen while that lay in no project
   *  (store.ts keeps the folder), or because its folder was put on the list there: the screen may drop it again. */
  kept?: boolean;
  /** The person took it off the screen's list (store.ts keeps its id): the screen shows it apart, to be put back.
   *  Only the screen is told of it; everything else reads the project as before. */
  hidden?: boolean;
  /** It was found from the folders the sessions worked in, while the Codex sidebar has projects and none of them (nor
   *  a folder kept from the screen) holds its folder: the screen lists it after those, apart (projects.ts). */
  found?: boolean;
}

/** How a session came to be. */
/** imported: a copy Codex made of a Claude Code session. */
export type Origin = "user" | "fork" | "spawned" | "subagent" | "side" | "imported";

/** What a session is doing: read from its record, and settled by what its client's live processes say (live.ts).
 *  running: a turn is under way. waiting: its last turn ended within a day, and it is the person's move. */
export type Activity = "running" | "waiting" | "idle" | "archived";

export interface Session {
  id: string;
  client: Client;
  projectId: string | null;
  cwd: string;
  title: string;
  model: string | null;
  startedAt: number;
  /** When this copy was made, if the import record says. Its inherited turns can be older. */
  importedAt?: number;
  updatedAt: number;
  origin: Origin;
  parentId: string | null;
  activity: Activity;
  /** While running: what it waits on the person for. approval: to be allowed something. input: an answer to a question it put. */
  needs?: "approval" | "input";
  /** The file being changed most recently, when the session is running. */
  nowFile: string | null;
  /** When it worked in a linked git worktree: the worktree's name in its repository, and the branch checked out there
   *  (as now, or as last seen when the worktree was deleted; null when none is). */
  worktree?: { name: string; branch: string | null };
  /** When it worked in a worktree Orca made for a task: what Orca knows of that worktree (orca.ts). */
  orca?: OrcaWorktree;
  /** Orca holds this session as a chat of its own: what is said to it can go by way of Orca, and shows there too. */
  inOrca?: true;
  recordPath: string | null;
  counts: { prompts: number; answers: number; changes: number };
  /** What the person marked it with on the screen (marks.ts), told only to a screen. given: the name its client gave
   *  it, when title is one of the person's own. pinned: since when it is kept at the top of the list. hidden: it is
   *  left out of the list. */
  given?: string;
  pinned?: number;
  hidden?: true;
  /** The last thing said to it from here came to nothing (sent.ts). Laid on by the screen, which is told of it apart. */
  failed?: Sent;
}

/** A session as a list names it: what it is called and what it is doing, without what it said. The screen's list shows
 *  the sessions of a project that is not on the map by these. */
export type SessionHead = Pick<Session, "id" | "client" | "projectId" | "title" | "activity" | "needs" | "updatedAt" | "orca" | "given" | "pinned" | "hidden" | "failed"> & {
  /** Where it works: for what is done with its folder from the list. */
  cwd?: string;
};

/** A session kept at the top of the list, whichever project it is of: told of also while that project is not read. */
export type Pin = SessionHead & { projectId: string; pinned: number };

/** A worktree Orca made for a task: its folder, the name the person gave it (or Orca gave it after its branch), the
 *  comment and the branch Orca keeps for it, and the issues and pull requests linked to it, as the screen says them. Of
 *  a worktree removed since, only the folder and the name are known. */
export interface OrcaWorktree { path: string; name: string; comment: string; branch: string; links: string[] }

/** One thing in a session that context can be cut from: what the user typed, what the agent said, what it changed. */
export type ItemKind = "prompt" | "answer" | "change";

export interface Item {
  /** <session id>:<item key>. Codex and Claude Code use record positions that are not reused. Gemini uses native
   *  message and tool-call IDs because its record can be rewritten. */
  id: string;
  sessionId: string;
  turnId: string | null;
  kind: ItemKind;
  at: number;
  text: string;
  /** For a change: the file. */
  path?: string;
  /** For a change when its record distinguishes writing a new file from editing one. */
  operation?: "create" | "edit";
  /** For an answer: whether it closed its turn. */
  final?: boolean;
  /** For a prompt: what a hook put with it. It reached the agent along with the prompt, but nobody typed it there. */
  added?: string;
  /** For a prompt: how many pictures came with it. They are not text, so no piece can be cut from them. */
  images?: number;
}

/** An item without its text, for drawing. */
export type ItemHead = Omit<Item, "text" | "added"> & { size: number; label: string };

/** A file a session read (reads.ts): by a tool for reading files, or by a command that prints one. Kept beside the
 *  items: it is not something said, and an item is known by its number. at: when it was read. path: in full. */
export interface Read {
  sessionId: string;
  at: number;
  path: string;
}

/** Something an agent did between a request and its answer: a tool it ran (steps.ts). It is no item: no piece is cut from
 *  it, and the map does not know of it. what: what it was about (a command, a file), cut short. cut: its turn ended
 *  before the record said how it came out. */
export interface Step {
  id: string;
  name: string;
  what: string;
  state: "running" | "done" | "failed" | "cut";
  at: number;
}

/** Where on a session a link starts or ends. */
export interface End {
  sessionId: string;
  at: number;
  /** The item the link is about. For the line of a fork, at the parent's end: the request of the parent that the
   *  fork was made before (the fork knows what was said before it, and not it nor what followed). Left out when
   *  the parent has said nothing since the fork was made. */
  itemId?: string;
  /** Character range within the item's text, when the link is about a part of it. */
  start?: number;
  end?: number;
}

/** recorded: the record says so. paste: found by matching text. read: the record says a session read a file after
 *  another changed it; whether it used what it read, the record does not say. (Overlap is not a link; see Overlap.)
 *  handoff: Orca handed a session on to another agent ("에이전트에게 넘기기"): the new session's first request names the
 *  record of the one it carries on. */
export type Grade = "recorded" | "read" | "paste";
export type LinkKind = "fork" | "spawn" | "subagent" | "side" | "import" | "handoff" | "transfer" | "read" | "paste";

export interface Link {
  id: string;
  grade: Grade;
  kind: LinkKind;
  from: End;
  to: End;
  /** For a piece that was sent: how many characters. For a paste: how many of the prompt's letters were found in the source. */
  chars?: number;
  /** For a piece that was sent: its text, or the beginning of it. For a paste: the longest stretch that matches. */
  excerpt?: string;
  /** For a paste: the stretches that match, longest first, as ranges of the source item's text and of the prompt's. */
  parts?: { from: [number, number]; to: [number, number] }[];
  /** For a piece that was sent: it was a summary its session's agent wrote of its talk (Piece.summary), not a stretch
   *  cut from the item at the link's start. That item is the last the summary was written after. */
  summary?: boolean;
  /** For a read: the file, in full. The link goes from the change of it that was read to the request of the turn that read it. */
  path?: string;
}

/** One move of a piece along a link, found by following it: back towards where it first appeared, or onward to where it went. */
export interface TraceStep {
  dir: "back" | "onward";
  /** 1 is the move nearest the piece. */
  depth: number;
  link: Link;
  /** Set when the other end of this move is a session of a project that is not on the map: what that end is. The
   *  way stops there; with that project put on the map too, it is followed on. */
  far?: Place & { sessionId: string };
}

/** Which session an end of something is, said in full: for a project whose records do not hold that session. */
export interface Place {
  /** The project's id, and its name as the sidebar has it. */
  project: string;
  projectName: string;
  /** The session's name. */
  title: string;
  client: Client;
}

/** A piece of one item: the stretch of its text from start to end. */
export interface Piece {
  sessionId: string;
  itemId: string;
  start: number;
  end: number;
  /** Set when the piece goes to a session of another project: where it comes from, for that project. */
  where?: Place;
  /** Set when the piece is not cut from the item: it is the summary the session's own agent wrote, when this tool asked
   *  it to, of its talk up to and with that item (the id this tool keeps it under, store.ts). start and end are 0. */
  summary?: string;
}

/** A piece this tool sent to another session along with a message. The tool keeps these; the link is drawn only
 *  when the receiving session's record holds the piece's mark, so that what is drawn is what the record says. */
export interface Transfer {
  id: string;
  at: number;
  from: Piece;
  /** where: set when the piece comes from a session of another project: where it goes, for that project. */
  to: { sessionId: string; where?: Place };
  /** The piece as it was when it was sent. */
  text: string;
  /** hook: it was set to wait, and the client's hook put it with the next thing said to the session.
   *  orca, herdr: the plugin of the app the session runs in put it in a prompt that app sent the session (/api/take). */
  via?: "hook" | "orca" | "herdr";
}

/** A piece set to go with the next thing said to a session, wherever that is typed (the desktop app, a terminal,
 *  this screen). A hook in the session's client takes it then. Nothing has moved yet, so this is not a link. */
export interface Waiting {
  id: string;
  at: number;
  from: Piece;
  to: { sessionId: string; where?: Place };
  chars: number;
  excerpt: string;
  /** Something was said to the session after this was set and the piece did not go with it: the hook was not called there. */
  missed: boolean;
}

/** A piece that went between a session of this project and a session of another. It is not a line on the map (the
 *  other end is not on it); it is listed with the session of this project it belongs to.
 *  in: it arrived here (the receiving record holds its mark). out: it was sent from here; whether it arrived is for
 *  the other project's records to say. */
export interface FarLink {
  id: string;
  dir: "in" | "out";
  /** The session of this project, and the place in it: the prompt the piece came with, or the stretch it was cut from. */
  sessionId: string;
  itemId?: string;
  start?: number;
  end?: number;
  at: number;
  chars: number;
  excerpt: string;
  /** It was a summary its session's agent wrote of its talk (Piece.summary), not a stretch cut from an item. */
  summary?: boolean;
  /** The other end. For a piece that came in: also the stretch it was cut from there. */
  other: Place & { sessionId: string; itemId?: string; start?: number; end?: number };
}

/** Whether a client has the hook that takes waiting pieces. untrusted: there, but the person has not approved it (Codex asks). */
export type HookState = "ready" | "untrusted" | "absent";

export interface ClaudeClientStatus {
  source: "override" | "path" | "desktop" | null;
  version?: string;
  auth: "ready" | "login" | "unknown";
  loginCommand?: string;
  installed: boolean;
}

/** A file more than one session changed. Drawn as a tie, never as an arrow: it does not say context moved. */
export interface Overlap {
  path: string;
  touches: { sessionId: string; at: number; itemId: string }[];
  /** Two sessions that changed the file within half an hour of each other, and from when to when they went on doing
   *  so (a change more than half an hour after the last of a stretch begins another). a sorts before b; by: the one of
   *  the two that made the last change of the stretch. Left out when there are none, and in a record exported before
   *  it was kept. */
  close?: { a: string; b: string; from: number; to: number; by: string }[];
}

/** One request typed into several sessions, each within half an hour of the one before (paste.ts): the same work given
 *  to several agents, as a rule to compare what they make of it. Nothing moved between them, so it is drawn round
 *  their tiles, never as an arrow. members: for each session, its first request of these words, in the order they
 *  were said. excerpt: the beginning of the words. chars: how many letters they are, as a screen shows them. */
export interface SameRequest {
  id: string;
  excerpt: string;
  chars: number;
  members: { sessionId: string; itemId: string; at: number }[];
}

/** A stretch of what a session said that the person marked as a conclusion (store.ts keeps these). text: the stretch
 *  as it was when it was marked, cut short. replaces: a conclusion of the same session the person said this one takes
 *  the place of; null when it takes the place of none. */
export interface Conclusion {
  id: string;
  at: number;
  sessionId: string;
  itemId: string;
  start: number;
  end: number;
  text: string;
  replaces: string | null;
}

/** A conclusion as the map is told of it (conclusions.ts), with who has it, by session (a subagent's is its session's).
 *  replacedBy: the conclusion said to take its place. got: the sessions it reached. old: the sessions that have only a
 *  conclusion it takes the place of. none: the sessions at work or waiting that have none of them. */
export interface ConclusionView extends Conclusion {
  replacedBy: string | null;
  got: string[];
  old: string[];
  none: string[];
}

/** A message waiting to go after the session's current turn. The screen sees counts for its attachments. */
export interface FollowUp {
  id: string;
  text: string;
  pieces: number;
  files: number;
  status: "waiting" | "sending" | "failed";
  error?: string;
}

/** What became of one thing said to a session from this tool (sent.ts): told to every screen, whether or not the session
 *  is on its map. */
export interface Sent {
  /** The reservation's id, or the turn's when it went at once. */
  id: string;
  session: string;
  project: string;
  projectName: string;
  title: string;
  client: Client;
  /** When the person said it. */
  said: number;
  /** When a turn was begun with it. */
  from?: number;
  /** When it came to this. */
  at: number;
  /** waiting: it goes once the session's turn has ended. running: the session is at it. asks: it waits to be allowed
   *  something. given: Orca took it, and the turn is Orca's from there on. stopped: by the person,
   *  or a reservation that is no longer to be sent (error: why). */
  state: "waiting" | "running" | "asks" | "given" | "done" | "stopped" | "failed";
  /** Why it failed. */
  error?: string;
  /** It failed before the session said or did anything about it, so that it can be said again. Not so when the words
   *  may have gone in all the same. */
  unsaid?: true;
  /** It failed, and whether the session took the words is not known. */
  maybe?: true;
  /** The words are still there, in the reservation that could not be delivered. */
  reserved?: true;
  /** The person has seen that it failed, or has said something else to the session since: nothing is marked with it. */
  seen?: true;
}
/** at: rises with every change, so that what is heard late does not take the place of what is newer. server: another
 *  one with every start of the server, which knows nothing of the turns of the one before. */
export interface SentNow { at: number; server: string; sent: Sent[] }

/** What happens in a turn carried on from this tool, as the screen is told of it. */
export type TurnEvent =
  /** What was said to begin the turn, and when. */
  | { t: "prompt"; text: string; at?: number }
  /** A piece of what the agent is saying. */
  | { t: "text"; d: string }
  /** The agent starts a new message. */
  | { t: "break" }
  /** Something the agent does between messages: a command, a change to a file, another tool. */
  /** orca: Orca took the request, and the turn is its own from here on. */
  | { t: "step"; kind: "command" | "change" | "tool" | "orca"; label: string }
  /** The agent asks leave for something; it waits until the person answers. */
  | { t: "ask"; id: string; title: string; detail: string }
  | { t: "answered"; id: string; allow: boolean }
  /** maybe: it failed, but the session may have taken the words all the same. */
  | { t: "done"; ok: boolean; error?: string; maybe?: true };

export interface Snapshot {
  version: 1;
  madeAt: number;
  /** What is on the screen. When several projects are put on one map: all of them as one (its id is their ids,
   *  joined by commas; its folders are all of theirs), and each session says which of them it is in. */
  project: Project;
  /** The projects on the map, when there is more than one. */
  projects?: Project[];
  sessions: Session[];
  items: ItemHead[];
  links: Link[];
  /** Pieces set to go and not yet gone. */
  waiting: Waiting[];
  /** Pieces that went between this project's sessions and other projects'. */
  far?: FarLink[];
  hooks: Record<Client, HookState>;
  overlaps: Overlap[];
  /** Requests typed into more than one session. Left out in a record exported before they were kept. */
  sameRequests?: SameRequest[];
  /** The conclusions the person marked in what the sessions on the map said, with who has which. Not exported. */
  conclusions?: ConclusionView[];
  /** What could not be read, said plainly rather than left out silently. */
  notes: string[];
  /** What became of what was said from here, to whatever session, as it stood when this was handed out. */
  sent?: SentNow;
}

/** A stretch of a session's talk that was said and then taken back: a request of it was said again in another way
 *  (Codex, in the app), or the talk was taken back to before it (Claude Code). The agent no longer has it, so it is
 *  not of the talk: it ties nothing and no piece is cut from it. It is kept to be looked at where it was said.
 *  before: the request of the talk it is shown before, the first made after the stretch began; null when none was. */
export interface Gone {
  before: string | null;
  items: Item[];
}

/** A session as another program is told of it in a session's context: its name and client, and its project when that
 *  is another one than the session's. */
export interface ContextSession { sessionId: string; title: string; client: Client | null; project?: { id: string; name: string } }

/** Something that came into a session or went out of it, as another program is told of it. grade: how it is known:
 *  recorded (a record says so), read (a file one of them changed, the other read after), paste (the letters match),
 *  waiting (set to go with the next thing said to the session, not gone yet). itemId: where it stands in this session;
 *  via: the subagent or side talk of it it came into or went out of. */
export interface ContextMove {
  grade: Grade | "waiting";
  kind: LinkKind;
  other: ContextSession & { itemId?: string };
  itemId?: string;
  via?: string;
  at: number;
  chars?: number;
  excerpt?: string;
  path?: string;
  summary?: boolean;
}

/** One session's context, for another program (context.ts): what came into it, what went out of it, the pieces set to
 *  wait for it or by it, and the sessions that changed the same files (atOnce: within half an hour of it, as the map
 *  warns of). open: the address, from the server's, that opens the screen on it. */
export interface SessionContext {
  session: Pick<Session, "id" | "title" | "client" | "cwd" | "recordPath" | "origin" | "parentId" | "activity" | "startedAt" | "updatedAt" | "worktree" | "orca"> & { project: { id: string; name: string } };
  open: string;
  received: ContextMove[];
  sent: ContextMove[];
  waiting: { in: ContextMove[]; out: ContextMove[] };
  sameFiles: { other: ContextSession; files: string[]; atOnce: boolean }[];
}
