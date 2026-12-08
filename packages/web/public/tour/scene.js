// The tour's steps on the screens made to look like the Claude app and ChatGPT (claude.html, chatgpt.html), the
// first two scenes of the first-run tour (packages/web/src/tour.ts has the third, on the tool's own screen).
// A step has one place to press: it is ringed and the rest of the screen dimmed a little, and a card says what to do
// and why. Pressing that place (or "이 단계 건너뛰기") does the step and goes on. How far the scene got is kept by
// the server while the tour lasts, so that the page opened again goes on from there.
//
// await loadTour()  what the server says of the tour: { story, progress }. A page opened when no tour is on goes to "/".
// startScene({ app, scene, steps, initial, render, needOpen, end, progress })
//   app        "claude" or "chatgpt": whose progress the server keeps
//   scene      what the card's top line calls the scene
//   steps[i]   { say, why, label, target(state) → Element | null, do(state), session?, open?, next? }
//              session: the session that must be open for the step; open: { say, why } said while it is not
//              a step with no target only says something: it is over when its button (next) is pressed
//   initial()  the state before the first step.  render(state, fresh): draws it; fresh: a step was just done
//   needOpen(state, session) → the row of the list that opens that session
//   end        { say, why, next, href }: what the card says once the steps are done, and where its button goes
//   progress   how many steps were done before
(() => {
  const style = document.createElement("style");
  style.textContent = [
    "#tour-layer { position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; font: 600 12.5px/1.2 -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', system-ui, sans-serif; }",
    "#tour-layer > * { position: absolute; left: 0; top: 0; }",
    "#tour-layer svg { width: 100%; height: 100%; }",
    "#tour-layer path { fill: rgba(18, 18, 24, .22); fill-rule: evenodd; }",
    "#tour-layer .tour-ring { border: 3px solid #C8641C; border-radius: 12px; animation: tour-pulse 1.2s ease-out infinite; }",
    "#tour-layer .tour-tag { padding: 5px 9px; border-radius: 8px; background: #C8641C; color: #FFFFFF; white-space: nowrap; }",
    "@keyframes tour-pulse { 0% { box-shadow: 0 0 0 0 rgba(200, 100, 28, .55); } 100% { box-shadow: 0 0 0 14px rgba(200, 100, 28, 0); } }",
    "#tour-card { position: fixed; z-index: 2147483001; left: 0; top: 0; width: 248px; display: flex; flex-direction: column; gap: 6px; padding: 10px 13px 12px; border: 1px solid #D5D1C7; border-top: 3px solid #C8641C; border-radius: 12px; background: #FFFFFF; color: #1F1E1B; box-shadow: 0 1px 2px rgba(16, 24, 40, .07), 0 6px 16px rgba(16, 24, 40, .1); font: 14px/1.45 -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', system-ui, sans-serif; }",
    "#tour-card button { font: inherit; cursor: pointer; }",
    "#tour-card .tour-top { display: flex; align-items: center; gap: 6px; color: #8A867C; font-size: 11.5px; }",
    "#tour-card .tour-scene { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    "#tour-card .tour-count { font-variant-numeric: tabular-nums; }",
    "#tour-card .tour-quit { height: 22px; margin-right: -6px; padding: 0 7px; border: 0; border-radius: 6px; background: transparent; color: #6B675E; font-size: 11.5px; }",
    "#tour-card .tour-quit:hover, #tour-card .tour-skip:hover { background: #F1EFE9; color: #1F1E1B; }",
    "#tour-card .tour-say { font-size: 14px; font-weight: 650; line-height: 1.4; }",
    "#tour-card .tour-why { margin: 0; color: #5E5A52; font-size: 12.5px; line-height: 1.55; }",
    "#tour-card .tour-acts { display: flex; align-items: center; gap: 8px; margin-top: 4px; }",
    "#tour-card .tour-skip { height: 28px; margin-left: -8px; padding: 0 8px; border: 0; border-radius: 7px; background: transparent; color: #6B675E; font-size: 12px; }",
    "#tour-card .tour-go { height: 30px; margin-left: auto; padding: 0 13px; border: 0; border-radius: 8px; background: #C8641C; color: #FFFFFF; font-size: 12.5px; font-weight: 650; }",
    "#tour-card .tour-go:hover { background: #B05612; }",
    "@media (prefers-reduced-motion: reduce) { #tour-layer .tour-ring { animation: none; } }",
  ].join("\n");
  document.head.append(style);

  window.loadTour = async function () {
    const told = await fetch("/api/tour").then((answer) => answer.json()).catch(() => null);
    if (told?.on && told.story) return told;
    location.replace("/"); // no tour is on: the tool's own screen
    return new Promise(() => {});
  };

  window.startScene = function ({ app, scene, steps, initial, render, needOpen, end, progress }) {
    const layer = document.createElement("div");
    layer.id = "tour-layer";
    layer.innerHTML = '<svg><path></path></svg><div class="tour-ring"></div><div class="tour-tag"></div>';
    const card = document.createElement("div");
    card.id = "tour-card";
    card.setAttribute("role", "region");
    card.setAttribute("aria-label", "둘러보기 안내");
    card.innerHTML = '<div class="tour-top"><span class="tour-scene"></span><span class="tour-count"></span><button type="button" class="tour-quit">끝내기</button></div>'
      + '<b class="tour-say" aria-live="polite"></b><p class="tour-why"></p><div class="tour-acts"><button type="button" class="tour-skip">이 단계 건너뛰기</button><button type="button" class="tour-go">다음</button></div>';
    document.body.append(layer, card);
    const part = (selector) => layer.querySelector(selector) ?? card.querySelector(selector);
    const shown = (node, on) => { node.style.display = on ? "" : "none"; };
    part(".tour-scene").textContent = "둘러보기 · " + scene;

    let state = initial();
    let done = 0;
    let words = ""; // what the card says now
    let scrolledFor = -1; // the step whose place was scrolled into sight
    for (const step of steps.slice(0, progress)) {
      if (step.session) state.open = step.session;
      step.do(state);
      done += 1;
    }
    render(state, false);

    function advance() {
      const step = steps[done];
      if (!step) return;
      if (step.session) state.open = step.session;
      step.do(state);
      done += 1;
      render(state, true);
      fetch("/api/tour/progress", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app, value: done }) }).catch(() => {});
    }
    /** What to press now: the step's place, or, when the session it is in is not open, the row that opens it. */
    function hint() {
      const step = steps[done];
      if (!step || !step.target) return null;
      if (step.session && state.open !== step.session) {
        const row = needOpen(state, step.session);
        return row ? { element: row, label: "누르기", advances: false, say: step.open?.say, why: step.open?.why } : null;
      }
      const element = step.target(state);
      return element ? { element, label: step.label, advances: true } : null;
    }

    function tell(now) {
      const step = steps[done];
      const said = step ? [now?.say ?? step.say, now?.why ?? step.why, step.target ? "" : step.next ?? "다음"] : [end.say, end.why, end.next];
      const key = said.join("\n");
      if (key === words) return;
      words = key;
      part(".tour-say").textContent = said[0];
      part(".tour-why").textContent = said[1];
      part(".tour-go").textContent = said[2];
      shown(part(".tour-go"), Boolean(said[2]));
      shown(part(".tour-skip"), Boolean(step?.target));
      part(".tour-count").textContent = step ? done + 1 + " / " + steps.length : "";
    }
    /** The card goes where it covers nothing to press: the foot of the list first, then the corners of the talk. */
    function placeCard(box) {
      const width = card.offsetWidth;
      const height = card.offsetHeight;
      const side = document.querySelector("aside").getBoundingClientRect();
      const spots = [[side.x + (side.width - width) / 2, side.bottom - height - 12], [innerWidth - width - 16, 70], [innerWidth - width - 16, innerHeight - height - 120]];
      const clear = spots.find(([x, y]) => !box || x > box.right + 8 || x + width < box.left - 8 || y > box.bottom + 8 || y + height < box.top - 8);
      const [x, y] = clear ?? spots[0];
      card.style.transform = "translate(" + Math.round(x) + "px, " + Math.round(Math.max(8, y)) + "px)";
    }

    function frame() {
      requestAnimationFrame(frame);
      const now = hint();
      tell(now);
      const box = now?.element.getBoundingClientRect();
      if (now && box && scrolledFor !== done && (box.top < 60 || box.bottom > innerHeight - 20)) {
        now.element.scrollIntoView({ block: "center", behavior: "smooth" });
        scrolledFor = done;
      }
      const lit = Boolean(box && box.width);
      shown(part("svg"), lit);
      shown(part(".tour-ring"), lit);
      shown(part(".tour-tag"), lit);
      placeCard(lit ? box : null);
      if (!lit) return;
      const x = box.x - 6;
      const y = box.y - 6;
      const w = box.width + 12;
      const h = box.height + 12;
      part("path").setAttribute("d", "M0 0 H" + innerWidth + " V" + innerHeight + " H0 Z M" + x + " " + y + " h" + w + " v" + h + " h" + -w + " Z");
      const ring = part(".tour-ring");
      ring.style.transform = "translate(" + (x - 1) + "px, " + (y - 1) + "px)";
      ring.style.width = w - 4 + "px";
      ring.style.height = h - 4 + "px";
      const tag = part(".tour-tag");
      tag.textContent = now.label;
      // a button or a row a line high has its tag beside it, so as not to cover the words above; else above it (below at the top)
      const beside = h < 70 && x + w + 10 + tag.offsetWidth < innerWidth - 8;
      const left = beside ? x + w + 10 : Math.max(8, Math.min(innerWidth - tag.offsetWidth - 8, x));
      const top = beside ? y + h / 2 - tag.offsetHeight / 2 : y < 52 ? y + h + 8 : y - 38;
      tag.style.transform = "translate(" + left + "px, " + top + "px)";
    }

    // pressing the ringed place does the step; the screen's own answer to the press comes first (the bubbling phase)
    document.addEventListener("click", (event) => {
      if (card.contains(event.target)) return;
      const now = hint();
      if (now?.advances && now.element.contains(event.target)) advance();
    });
    part(".tour-skip").onclick = advance;
    part(".tour-go").onclick = () => {
      if (done < steps.length) return advance();
      location.assign(end.href);
    };
    part(".tour-quit").onclick = async () => {
      await fetch("/api/tour/end", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ how: "skipped" }) }).catch(() => {});
      location.assign("/");
    };
    requestAnimationFrame(frame);
  };
})();
