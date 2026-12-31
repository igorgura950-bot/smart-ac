// Vercel Function: Telegram надсилає сюди кожне повідомлення.
import { createBot } from '../lib/bot.js';

export default async function handler(req, res) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (req.method !== 'POST') return res.status(405).end();
  // Telegram додає цей заголовок сам, сторонні запити його не знають
  if (!secret || req.headers['x-telegram-bot-api-secret-token'] !== secret) return res.status(401).end();
  try {
    await createBot(process.env).handleUpdate(req.body);
  } catch (err) {
    console.error(err.message);
  }
  res.status(200).end(); // інакше Telegram повторюватиме те саме повідомлення
}
