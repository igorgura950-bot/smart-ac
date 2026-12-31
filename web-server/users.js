// Користувачі (data/users.json) і сесії. Паролі зберігаються лише як scrypt-хеш із сіллю.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SESSION_MS = 7 * 24 * 3600 * 1000;
const MAX_FAILS = 10;
const LOCK_MS = 10 * 60 * 1000;
const MAX_USERS = 200; // щоб відкритий в інтернет сайт не засипали акаунтами

export class Users {
  constructor(dir) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'users.json');
    this.users = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
    this.sessions = new Map(); // токен -> { name, expires }
    this.fails = new Map();    // ім'я -> { count, until }
  }

  find(name) {
    return this.users.find((u) => u.name.toLowerCase() === name.toLowerCase());
  }

  /** Постійний акаунт із налаштувань хостингу, де файли зникають після перезапуску */
  ensure(name, password) {
    this.users = this.users.filter((u) => u.name.toLowerCase() !== name.toLowerCase());
    const { token, error } = this.register(name, password);
    if (error) console.error(`DEMO_USER не створено: ${error}`);
    else this.closeSession(token);
  }

  register(name, password) {
    if (typeof name !== 'string' || !/^[\p{L}\p{N}_-]{3,24}$/u.test(name)) {
      return { error: "Ім'я має містити 3–24 символи: літери, цифри, _ або -" };
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return { error: 'Пароль має містити від 8 до 128 символів' };
    }
    if (this.users.length >= MAX_USERS) return { error: 'Забагато акаунтів' };
    if (this.find(name)) return { error: "Таке ім'я вже зайняте" };
    const salt = randomBytes(16).toString('hex');
    this.users.push({ name, salt, hash: hash(password, salt), createdAt: new Date().toISOString() });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.users, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    return { token: this.openSession(name) };
  }

  login(name, password) {
    const wrong = { error: "Неправильне ім'я або пароль" };
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 128) return wrong;
    const user = this.find(name);
    if (!user) return wrong;
    const fail = this.fails.get(user.name);
    if (fail?.count >= MAX_FAILS && fail.until > Date.now()) {
      return { error: 'Забагато спроб. Спробуйте через 10 хвилин' };
    }
    const ok = timingSafeEqual(Buffer.from(hash(password, user.salt)), Buffer.from(user.hash));
    if (!ok) {
      const count = fail && fail.until > Date.now() ? fail.count + 1 : 1;
      this.fails.set(user.name, { count, until: Date.now() + LOCK_MS });
      return wrong;
    }
    this.fails.delete(user.name);
    return { token: this.openSession(user.name) };
  }

  openSession(name) {
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, { name, expires: Date.now() + SESSION_MS });
    return token;
  }

  closeSession(token) {
    this.sessions.delete(token);
  }

  /** Ім'я користувача за заголовком Cookie або null */
  fromCookie(header = '') {
    const token = readToken(header);
    const session = token && this.sessions.get(token);
    if (!session) return null;
    if (session.expires < Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return session.name;
  }
}

export const readToken = (header = '') => /(?:^|;\s*)session=([a-f0-9]{64})/.exec(header)?.[1];
const hash = (password, salt) => scryptSync(password, salt, 64).toString('hex');
