const FORMAT = "customer-book-encrypted";
const VERSION = 1;
const ITERATIONS = 600_000;
const MIN_PASSWORD_LENGTH = 12;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const encoder = new TextEncoder();
const metadata = encoder.encode(FORMAT + ":" + VERSION);

const invalidBackup = () => new Error("加密备份格式不正确，或文件已经损坏。");

export class BackupUnlockError extends Error {
  constructor() {
    super("密码不正确，或备份文件已损坏。");
    this.name = "BackupUnlockError";
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== "string") throw invalidBackup();
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    throw invalidBackup();
  }
}

function webCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error("请通过 HTTPS 或本机试用地址打开客户本，再处理加密备份。");
  return globalThis.crypto;
}

async function deriveKey(password, salt, usage) {
  const { subtle } = webCrypto();
  const encoded = encoder.encode(password);
  let material;
  try {
    material = await subtle.importKey("raw", encoded, "PBKDF2", false, ["deriveKey"]);
  } finally {
    encoded.fill(0);
  }
  return subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: ITERATIONS, salt },
    material, { name: "AES-GCM", length: 256 }, false, [usage]
  );
}

const algorithm = (iv) => ({ name: "AES-GCM", iv, additionalData: metadata, tagLength: 128 });

export function validateBackupPassword(password, repeated) {
  if ([...password].length < MIN_PASSWORD_LENGTH || !password.trim()) return "请设置至少 12 个字符的备份密码。";
  if (password !== repeated) return "两次填写的密码不一致。";
  return "";
}

export async function encryptBackup(value, password) {
  const crypto = webCrypto();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const key = await deriveKey(password, salt, "encrypt");
  const plaintext = encoder.encode(JSON.stringify(value));
  let ciphertext;
  try {
    ciphertext = await crypto.subtle.encrypt(algorithm(iv), key, plaintext);
  } finally {
    plaintext.fill(0);
  }
  return {
    format: FORMAT, version: VERSION, salt: bytesToBase64(salt), iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext))
  };
}

export function readEncryptedEnvelope(value) {
  if (value?.format !== FORMAT) return null;
  if (value.version !== VERSION) throw new Error("这份加密备份需要更新版的客户本。");
  const salt = base64ToBytes(value.salt);
  const iv = base64ToBytes(value.iv);
  const ciphertext = base64ToBytes(value.ciphertext);
  if (salt.length !== SALT_LENGTH || iv.length !== IV_LENGTH || ciphertext.length <= 16) throw invalidBackup();
  return { salt, iv, ciphertext };
}

export async function decryptBackup(envelope, password) {
  const { subtle } = webCrypto();
  const key = await deriveKey(password, envelope.salt, "decrypt");
  let plaintext;
  try {
    plaintext = new Uint8Array(await subtle.decrypt(algorithm(envelope.iv), key, envelope.ciphertext));
  } catch (error) {
    if (error.name === "OperationError") throw new BackupUnlockError();
    throw error;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch {
    throw invalidBackup();
  } finally {
    plaintext.fill(0);
  }
}
