// Локальний запуск бота: сам запитує в Telegram нові повідомлення, Vercel не потрібен.
import '../shared/config.js'; // читає .env
import { createBot } from './lib/bot.js';

if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.BOT_API_KEY) {
  console.error('Задайте TELEGRAM_BOT_TOKEN і BOT_API_KEY у .env');
  process.exit(1);
}
const bot = createBot(process.env);
console.log('бот чекає на повідомлення');

let offset = 0;
while (true) {
  try {
    const updates = await bot.telegram('getUpdates', { offset, timeout: 25 });
    for (const update of updates) {
      offset = update.update_id + 1;
      await bot.handleUpdate(update).catch((err) => console.error(err.message));
    }
  } catch (err) {
    console.error(err.message);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
