// Майстер підключення бота: перевіряє токен, знаходить ваш чат і записує все у .env
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ROOT } from '../shared/config.js';
import { createBot } from './lib/bot.js';

const envFile = path.join(ROOT, '.env');
const rl = createInterface({ input: process.stdin, output: process.stdout });

console.log(`Підключення Telegram-бота.

1. У Telegram відкрийте @BotFather і надішліть йому /newbot.
2. Придумайте назву та ім'я бота (ім'я має закінчуватися на bot).
3. Скопіюйте токен, який він надішле. Нікому його не показуйте.
`);

const token = (await rl.question('Вставте токен і натисніть Enter: ')).trim();
rl.close();
if (!/^\d+:[\w-]{30,}$/.test(token)) fail('Це не схоже на токен. Він має вигляд 123456789:AAE...');

const { telegram } = createBot({ ...process.env, TELEGRAM_BOT_TOKEN: token });
let bot;
try {
  bot = await telegram('getMe', {});
  await telegram('deleteWebhook', {}); // інакше Telegram не віддає повідомлення напряму
} catch (err) {
  fail(err.message.startsWith('Telegram') ? `Telegram не прийняв токен (${err.message})` : 'Немає зв\'язку з Telegram. Перевірте інтернет.');
}

// Код доводить, що боту пише саме власник, а не випадкова людина
const code = String(randomInt(100000, 1000000));
console.log(`\nБот @${bot.username} знайдено. Відкрийте https://t.me/${bot.username}, натисніть Start і надішліть йому код: ${code}\nЧекаю до 5 хвилин...`);

const chatId = await waitForCode().catch((err) => fail(err.message));
save({ TELEGRAM_BOT_TOKEN: token, ALLOWED_CHAT_IDS: String(chatId), BOT_API_KEY: randomBytes(24).toString('hex') });
await telegram('sendMessage', {
  chat_id: chatId,
  text: 'Готово, цей чат може керувати кондиціонером. Запустіть start.bat на комп\'ютері й надішліть /start.',
}).catch(() => {});
console.log('\nГотово! Тепер запустіть start.bat і надішліть боту /start.');
console.log('Токен збережено у файлі .env. Не надсилайте цей файл іншим.');

async function waitForCode() {
  const end = Date.now() + 5 * 60 * 1000;
  let offset = 0;
  while (Date.now() < end) {
    const updates = await telegram('getUpdates', { offset, timeout: 20 });
    for (const update of updates) {
      offset = update.update_id + 1;
      if (update.message?.text?.trim() === code) {
        await telegram('getUpdates', { offset, timeout: 0 }); // позначає код прочитаним
        return update.message.chat.id;
      }
    }
  }
  throw new Error('Код не надійшов за 5 хвилин. Запустіть налаштування ще раз.');
}

// Змінює лише потрібні рядки, решта налаштувань у .env лишається
function save(values) {
  let text = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*$`, 'm');
    text = line.test(text) ? text.replace(line, `${key}=${value}`) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${key}=${value}\n`;
  }
  writeFileSync(envFile, text);
}

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}
