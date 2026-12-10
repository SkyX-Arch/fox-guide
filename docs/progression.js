"use strict";

const communityLevels = [
  { title: "Новичок", minimum: 0 },
  { title: "Участник", minimum: 25 },
  { title: "Завсегдатай", minimum: 60 },
  { title: "Проводник", minimum: 120 }
];

function communityProgress({ steps, polls }) {
  const points = steps * 10 + polls * 5;
  const index = communityLevels.findLastIndex(level => points >= level.minimum);
  return {
    points,
    level: index + 1,
    title: communityLevels[index].title,
    minimum: communityLevels[index].minimum,
    next: communityLevels[index + 1]?.minimum,
    achievements: [
      { title: "Первые шаги", detail: "Пройти все три шага знакомства", earned: steps >= 3 },
      { title: "Первый голос", detail: "Ответить в одном опросе", earned: polls >= 1 },
      { title: "Голос сообщества", detail: "Ответить в семи ежедневных опросах", earned: polls >= 7 }
    ]
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { communityProgress };
