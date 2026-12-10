import assert from "node:assert/strict";
import { test } from "node:test";
import { price } from "./fare.js";

test("저녁 상영은 기본 값", () => assert.equal(price({ startsAt: "21:00", age: 30 }), 12000));
test("두 자리로 적은 오전 상영은 30% 할인", () => assert.equal(price({ startsAt: "09:30", age: 30 }), 8400));
test("한 자리로 적은 오전 상영도 30% 할인", () => assert.equal(price({ startsAt: "9:30", age: 30 }), 8400));
test("청소년의 조조는 조조 할인 뒤에 2,000원을 뺀다", () => assert.equal(price({ startsAt: "8:50", age: 16 }), 6400));
test("청소년의 저녁 상영은 2,000원 할인", () => assert.equal(price({ startsAt: "19:10", age: 15 }), 10000));
