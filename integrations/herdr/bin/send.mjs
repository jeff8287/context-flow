// The send-now action: the pieces set to wait for the focused agent's session go to it now, in a prompt of their
// own, instead of with the next thing typed there.
import { projectOf } from "../lib/context-flow.mjs";
import { agents, focusedPane, herdr, integrationFor, reportWaiting, sendNow, sessionOf } from "../lib/herdr.mjs";

const say = (body) => herdr(["notification", "show", "Context Flow", "--body", body]);
try {
  const agent = agents().find((one) => one.pane_id === focusedPane());
  const session = sessionOf(agent);
  const project = session ? await projectOf(agent.foreground_cwd ?? agent.cwd) : null;
  if (!agent) say("고른 pane에 에이전트가 없습니다");
  else if (!session) say("이 에이전트의 세션을 Herdr가 모릅니다. " + (integrationFor(agent) ?? "그 에이전트의 Herdr integration") + "을 설치한 뒤 에이전트를 다시 띄워 주세요");
  else if (!project) say("이 에이전트의 폴더가 Context Flow의 어느 프로젝트에도 없습니다");
  else {
    const sent = await sendNow({ pane: agent.pane_id, project: project.id, session });
    say(sent ? "조각 " + sent + "개를 보냈습니다" : "이 에이전트에 걸어 둔 조각이 없습니다");
    reportWaiting(agent);
  }
} catch (error) {
  say("보내지 못했습니다: " + error.message);
  process.exitCode = 1;
}
