// chrome.storage.local を使ったプロジェクト保存。area は注入可能（テスト用）。
import { LIMITS, parseProject } from './model.js';

const PREFIX = 'project:';

export class ConflictError extends Error {}
export class QuotaError extends Error {}

const byteLength = value => new TextEncoder().encode(JSON.stringify(value)).length;

export function createStore(area) {
  const keyOf = id => PREFIX + id;

  async function loadAll() {
    const all = await area.get(null);
    const projects = [];
    const broken = [];
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith(PREFIX)) continue;
      try { projects.push(parseProject(value)); } catch (error) { broken.push({ key, reason: error.message }); }
    }
    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { projects, broken }; // 一覧はキャッシュではなく各プロジェクト本体から再構築する。
  }

  async function load(id) {
    const got = await area.get(keyOf(id));
    return got[keyOf(id)] ? parseProject(got[keyOf(id)]) : null;
  }

  async function usedBytes() {
    const all = await area.get(null);
    return Object.entries(all).filter(([k]) => k.startsWith(PREFIX)).reduce((sum, [, v]) => sum + byteLength(v), 0);
  }

  // expectedRevision が保存済みの revision と異なる場合は上書きせず ConflictError。
  // （同時書き込みの防止は編集ロックが担い、revision は想定外の更新の検知に使う）
  async function save(project, expectedRevision) {
    const key = keyOf(project.id);
    const existing = (await area.get(key))[key];
    if (existing && existing.revision !== expectedRevision) throw new ConflictError('他の場所でこのプロジェクトが更新されています。再読み込みしてください。');
    const next = { ...project, revision: expectedRevision + 1, updatedAt: new Date().toISOString() };
    const size = byteLength(next);
    if (size > LIMITS.singleJsonBytes) throw new QuotaError('プロジェクトのサイズが上限（1MiB）を超えています。');
    const others = (await usedBytes()) - (existing ? byteLength(existing) : 0);
    if (others + size > LIMITS.totalStorageBytes) throw new QuotaError('保存容量の目安（8MiB）を超えるため保存できません。不要なプロジェクトを削除するか、JSONで退避してください。');
    await area.set({ [key]: next });
    return next;
  }

  // 新規作成（revision は 1 から）。既存IDなら失敗させる。
  async function create(project) {
    const key = keyOf(project.id);
    if ((await area.get(key))[key]) throw new ConflictError('同じIDのプロジェクトが既に存在します。');
    const size = byteLength(project);
    if (size > LIMITS.singleJsonBytes) throw new QuotaError('プロジェクトのサイズが上限（1MiB）を超えています。');
    if ((await usedBytes()) + size > LIMITS.totalStorageBytes) throw new QuotaError('保存容量の目安（8MiB）を超えるため保存できません。');
    await area.set({ [key]: project });
    return project;
  }

  async function remove(id) {
    await area.remove(keyOf(id));
  }

  return { loadAll, load, save, create, remove, usedBytes };
}

// プロジェクト単位の編集権（1タブのみ）。取得できなければ null。
export async function acquireEditLock(projectId, locks = globalThis.navigator?.locks) {
  if (!locks) return { release() {} }; // Web Locks 非対応環境では排他できない
  return new Promise(resolve => {
    locks.request(`kurumi-chatbot:project:${projectId}`, { ifAvailable: true }, lock => {
      if (!lock) { resolve(null); return undefined; }
      return new Promise(release => resolve({ release }));
    });
  });
}
