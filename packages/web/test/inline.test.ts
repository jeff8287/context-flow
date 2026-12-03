// What a line of a talk is taken to hold: a dollar sign opens and closes math only where it can, and prices and shell
// variables stay words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INLINE } from "../src/inline.ts";

const KINDS = ["code", "display", "math", "paren", "bold", "picture", "link"];
/** What is found in a line, each with what it was taken for. */
const found = (line: string) => [...line.matchAll(INLINE)].map((one) => KINDS[one.slice(1).findIndex(Boolean)] + " " + one[0]);
const TICK = String.fromCharCode(96);

test("a dollar sign opens and closes math only with no space inside it, and prices and shell variables stay words", () => {
  assert.deepEqual(found("수식 $x^2 + y^2$ 입니다"), ["math $x^2 + y^2$"]);
  assert.deepEqual(found("$a$와 $\\{b\\}$, $\\alpha$."), ["math $a$", "math $\\{b\\}$", "math $\\alpha$"]);
  assert.deepEqual(found("가격은 $5이고 배송비는 $3입니다"), []);
  assert.deepEqual(found("비용 $20, 시간 $30 절약"), []);
  assert.deepEqual(found("가격은 $5-$10 사이"), []);
  assert.deepEqual(found("PR $1 $2 인자"), []);
  assert.deepEqual(found("echo $HOME 다음에 $PATH 를 봅니다"), []);
  assert.deepEqual(found("cp $HOME/$USER 에"), []);
  assert.deepEqual(found("US$5 and US$6"), []);
  assert.deepEqual(found("\\$5 and \\$6"), []);
  // inside code a dollar sign is code; the rest is read as before
  assert.deepEqual(found(TICK + "echo $HOME$" + TICK + " 그리고 $$E=mc^2$$ 와 \\(a+b\\)"), ["code " + TICK + "echo $HOME$" + TICK, "display $$E=mc^2$$", "paren \\(a+b\\)"]);
  assert.deepEqual(found("**굵게** ![그림](a.png) [링크](b.md)"), ["bold **굵게**", "picture ![그림](a.png)", "link [링크](b.md)"]);
});
