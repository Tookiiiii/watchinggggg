import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mergeRecordUpdate, upgradeStoredRecord } from '../services/record-normalizer.js';
import { applyRecordFilters } from './file-storage.js';

function getOrInitApp(projectId) {
  if (getApps().length > 0) {
    return getApps()[0];
  }
  return initializeApp(projectId ? { projectId } : undefined);
}

function stripInternalFields(record) {
  if (!record || typeof record !== 'object') return record;
  const copy = { ...record };
  delete copy.sessionKey;
  delete copy.updatedAtMs;
  return copy;
}

export class FirestoreStorage {
  constructor(options = {}) {
    this.projectId = options.projectId;
    this.databaseId = options.databaseId;
    this.maxRecords = options.maxRecords || 1000;
    this.collectionName = options.collectionName || 'records';
    this._db = null;
  }

  getBackendInfo() {
    return {
      type: 'firestore',
      location: `${this.projectId}/${this.databaseId}`
    };
  }

  _getCollection() {
    if (!this._db) {
      const app = getOrInitApp(this.projectId);
      this._db = getFirestore(app, this.databaseId);
    }
    return this._db.collection(this.collectionName);
  }

  async upsertRecord(incoming) {
    const col = this._getCollection();
    const sessionKey = incoming.sessionId ? `${incoming.quizId}:${incoming.sessionId}` : '';

    let saved = incoming;
    let created = true;

    if (sessionKey) {
      const snap = await col.where('sessionKey', '==', sessionKey).limit(1).get();
      if (!snap.empty) {
        const doc = snap.docs[0];
        const parsed = upgradeStoredRecord(stripInternalFields(doc.data()));
        if (parsed) {
          saved = mergeRecordUpdate(parsed, incoming);
          created = false;
        }
      }
    }

    const updatedAtMs = Date.parse(saved.updatedAt || saved.createdAt || new Date().toISOString()) || Date.now();
    const docData = JSON.parse(JSON.stringify({
      ...saved,
      sessionKey,
      updatedAtMs
    }));

    await col.doc(saved.id).set(docData);

    // Trim oldest records if collection exceeds maxRecords.
    try {
      const countSnap = await col.count().get();
      const total = countSnap.data().count;
      if (total > this.maxRecords) {
        const excess = total - this.maxRecords;
        const staleSnap = await col.orderBy('updatedAtMs', 'asc').limit(excess).get();
        if (!staleSnap.empty) {
          const batch = this._db.batch();
          for (const doc of staleSnap.docs) {
            batch.delete(doc.ref);
          }
          await batch.commit();
        }
      }
    } catch {
      // Non-fatal trimming failure; record is already persisted.
    }

    return { record: saved, created };
  }

  async listRecords(filters = {}) {
    const col = this._getCollection();
    const snap = await col.orderBy('updatedAtMs', 'desc').limit(this.maxRecords).get();
    const records = [];
    for (const doc of snap.docs) {
      const parsed = upgradeStoredRecord(stripInternalFields(doc.data()));
      if (parsed) records.push(parsed);
    }
    return applyRecordFilters(records, filters);
  }

  async deleteRecord(id) {
    const col = this._getCollection();
    const ref = col.doc(String(id));
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    return true;
  }

  async clearRecords(options = {}) {
    const col = this._getCollection();
    const query = options.quizId ? col.where('quizId', '==', options.quizId) : col;
    const snap = await query.get();
    const docs = snap.docs;
    const chunkSize = 450;

    for (let i = 0; i < docs.length; i += chunkSize) {
      const batch = this._db.batch();
      for (const doc of docs.slice(i, i + chunkSize)) {
        batch.delete(doc.ref);
      }
      await batch.commit();
    }

    return { deleted: docs.length };
  }
}
