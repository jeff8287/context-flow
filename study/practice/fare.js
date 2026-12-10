// 영화표 값(원). 규칙은 README.md에 있습니다.
const BASE = 12000;
const MORNING_PERCENT_OFF = 30;
const YOUTH_OFF = 2000;

/** 상영이 오전 10시 전에 시작하는지. startsAt은 "9:30", "21:00" 같은 시각입니다. */
export function isMorning(startsAt) {
  return startsAt < "10:00";
}

export function price({ startsAt, age }) {
  let won = BASE;
  if (isMorning(startsAt)) won -= (won * MORNING_PERCENT_OFF) / 100;
  if (age >= 13 && age <= 18) won -= YOUTH_OFF;
  return Math.floor(won / 100) * 100;
}
