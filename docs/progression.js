"use strict";

const communityLevels = [
  { title: "Новичок", minimum: 0 },
  { title: "Участник", minimum: 25 },
  { title: "Завсегдатай", minimum: 60 },
  { title: "Проводник", minimum: 120 },
  { title: "Наставник", minimum: 250 },
  { title: "Хранитель", minimum: 500 }
];

function communityProgress({ steps, polls, bookmarks = 0, signups = 0, messages = 0, chatDays = 0, chatXp = 0,
  grants = 0, grantXp = 0 }) {
  const points = steps * 10 + polls * 5 + chatXp + grantXp;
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
      { title: "Три мнения", detail: "Ответить в трёх опросах", earned: polls >= 3 },
      { title: "Голос сообщества", detail: "Ответить в семи ежедневных опросах", earned: polls >= 7 },
      { title: "На потом", detail: "Сохранить первую статью", earned: bookmarks >= 1 },
      { title: "Своя подборка", detail: "Собрать три закладки", earned: bookmarks >= 3 },
      { title: "До встречи", detail: "Записаться на встречу", earned: signups >= 1 },
      { title: "Начало разговора", detail: "Получить опыт за первое сообщение", earned: messages >= 1 },
      { title: "В диалоге", detail: "Получить опыт за десять сообщений", earned: messages >= 10 },
      { title: "На связи", detail: "Написать сообщения с опытом в пять разных дней", earned: chatDays >= 5 },
      { title: "Собеседник", detail: "Получить опыт за пятьдесят сообщений", earned: messages >= 50 },
      { title: "Спасибо от команды", detail: "Получить первое начисление от администратора", earned: grants >= 1 },
      { title: "Вклад в сообщество", detail: "Получить три начисления от команды", earned: grants >= 3 }
    ]
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { communityProgress };
