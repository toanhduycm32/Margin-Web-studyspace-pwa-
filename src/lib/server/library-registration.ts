import { signMap } from "./crypto";
import { AppError } from "./errors";
import { readLegacy, transaction7, v7Requested, type DB } from "./catalog-v7-store";
import { transaction } from "./section-quiz-runtime-store";

export type DocumentRegistration = { id: string; publicationRoot: string };

function validRegistration(value: DocumentRegistration): boolean {
  const validId = /^[A-Za-z0-9_-]{8,100}$/;
  return typeof value.id === "string" && typeof value.publicationRoot === "string" &&
    validId.test(value.id) && validId.test(value.publicationRoot) && value.id !== value.publicationRoot;
}

function hasRegistrations(db: DB) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_registrations'").get();
}

function lookup(db: DB, key: string): DocumentRegistration | null {
  if (!hasRegistrations(db)) return null;
  const saved = db.prepare("SELECT id, publicationRoot FROM document_registrations WHERE slot=?").get(key) as
    DocumentRegistration | undefined;
  if (saved && !validRegistration(saved)) throw new AppError(409, "Mã đăng ký tài liệu đã lưu không hợp lệ.");
  return saved ?? null;
}

function conflict(): never {
  throw new AppError(409, "Bản đăng ký PDF đã khác. Các bản ghi hiện có được giữ nguyên.", "DOCUMENT_REGISTRATION_CHANGED");
}

// Each store enforces unique identities locally. Also check the other store before using a pair.
function checkOtherSlots(db: DB, key: string, pair: DocumentRegistration) {
  if (!hasRegistrations(db)) return;
  if (db.prepare(`SELECT 1 FROM document_registrations WHERE slot<>?
      AND (id IN (?, ?) OR publicationRoot IN (?, ?)) LIMIT 1`)
    .get(key, pair.id, pair.publicationRoot, pair.id, pair.publicationRoot)) conflict();
}

// Reserve the same Drive identities across processes sharing the local runtime database.
// No Drive or other network call runs inside this transaction.
export function documentRegistration(owner: string, sourceId: string, proposed?: DocumentRegistration): DocumentRegistration | null {
  const key = signMap(["document-registration-v1", owner, sourceId]);
  const v7 = v7Requested();
  const transact = v7 ? transaction7 : transaction;
  return transact(db => {
    if (proposed && !validRegistration(proposed)) throw new AppError(409, "Mã đăng ký tài liệu không hợp lệ.");
    if (v7) {
      const current = lookup(db, key);
      // The legacy database stays read-only. A racing proposal cannot replace an existing binding.
      const legacy = readLegacy(old => {
        const saved = lookup(old, key);
        if (saved && current && (saved.id !== current.id || saved.publicationRoot !== current.publicationRoot)) conflict();
        const pair = saved ?? current ?? proposed;
        if (pair) checkOtherSlots(old, key, pair);
        return saved;
      });
      const pair = legacy ?? current ?? proposed;
      if (pair) checkOtherSlots(db, key, pair);
      if (legacy || current || !proposed) return legacy ?? current;
    }
    if (proposed) {
      db.exec(`CREATE TABLE IF NOT EXISTS document_registrations (
        slot TEXT PRIMARY KEY NOT NULL,
        id TEXT NOT NULL UNIQUE,
        publicationRoot TEXT NOT NULL UNIQUE
      )`);
      db.prepare("INSERT INTO document_registrations VALUES (?, ?, ?) ON CONFLICT(slot) DO NOTHING")
        .run(key, proposed.id, proposed.publicationRoot);
    }
    return lookup(db, key);
  });
}
