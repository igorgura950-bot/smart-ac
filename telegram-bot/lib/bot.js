// Логіка бота. Не залежить від того, як прийшло повідомлення:
// через webhook на Vercel (api/webhook.js) чи через опитування локально (polling.js).
const MODES = { cool: 'холод', heat: 'тепло', fan: 'вентилятор' };

const KEYBOARD = {
  inline_keyboard: [
    [{ text: 'Увімкнути', callback_data: '/on' }, { text: 'Вимкнути', callback_data: '/off' }],
    [{ text: '20°', callback_data: '/temp 20' }, { text: '22°', callback_data: '/temp 22' }, { text: '24°', callback_data: '/temp 24' }],
    [{ text: 'Холод', callback_data: '/mode cool' }, { text: 'Тепло', callback_data: '/mode heat' }, { text: 'Вентилятор', callback_data: '/mode fan' }],
    [{ text: 'Отримати дані', callback_data: '/status' }],
  ],
};

const HELP = [
  '/on – увімкнути', '/off – вимкнути', '/status – отримати дані',
  '/temp 22 – бажана температура, 16–30', '/mode cool | heat | fan – режим', '/fan 1 | 2 | 3 – швидкість вентилятора',
].join('\n');

export function createBot(env) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const telegramUrl = env.TELEGRAM_API || 'https://api.telegram.org';
  const apiUrl = (env.API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
  const deviceId = env.DEVICE_ID || 'ac-1';
  const allowed = new Set((env.ALLOWED_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));

  async function telegram(method, body) {
    const res = await fetch(`${telegramUrl}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(40000),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
    return data.result;
  }

  async function sendCommand(command, params) {
    let res;
    try {
      res = await fetch(`${apiUrl}/api/devices/${deviceId}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.BOT_API_KEY}` },
        body: JSON.stringify({ command, params }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error('Сервер кондиціонера не відповідає');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Помилка сервера ${res.status}`);
    return data;
  }

  function parse(text) {
    const [name, value] = text.trim().split(/\s+/);
    switch (name.split('@')[0]) {
      case '/on': return ['on'];
      case '/off': return ['off'];
      case '/status': return ['get'];
      case '/temp': return ['set', { targetTemp: Number(value?.replace(',', '.')) }];
      case '/mode': return ['set', { mode: value }];
      case '/fan': return ['set', { fanSpeed: Number(value) }];
      default: return null;
    }
  }

  function describe({ state, telemetry }) {
    const lines = [state.power
      ? `Кондиціонер увімкнено: ${MODES[state.mode]}, ${state.targetTemp}°, швидкість ${state.fanSpeed}`
      : 'Кондиціонер вимкнено'];
    if (telemetry) {
      lines.push(`У кімнаті ${telemetry.temperature}°, вологість ${Math.round(telemetry.humidity)} %`);
      lines.push(`Споживання ${telemetry.powerW} Вт`);
    }
    return lines.join('\n');
  }

  async function handleUpdate(update) {
    const callback = update.callback_query;
    const chatId = (callback?.message ?? update.message)?.chat?.id;
    const text = callback?.data ?? update.message?.text;
    if (!chatId || !text) return;
    if (callback) await telegram('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});

    if (!allowed.has(String(chatId))) {
      return telegram('sendMessage', {
        chat_id: chatId,
        text: `Цей чат не має доступу. Додайте його id до ALLOWED_CHAT_IDS: ${chatId}`,
      });
    }

    let answer = HELP;
    const command = parse(text);
    if (command) {
      try {
        answer = describe(await sendCommand(...command));
      } catch (err) {
        answer = `Не вийшло: ${err.message}`;
      }
    }
    await telegram('sendMessage', { chat_id: chatId, text: answer, reply_markup: KEYBOARD });
  }

  return { handleUpdate, telegram };
}
