import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AlphaEventRecord, AlphaRecord, EvaluationRecord, PnlSeriesRecord } from './types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutUser() {
  return signOut(auth);
}

function sanitizeId(raw: string, maxLen = 128): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
}

export async function loadUserWorkspace(uid: string): Promise<{
  alphas: AlphaRecord[];
  evaluations: EvaluationRecord[];
  events: AlphaEventRecord[];
  pnlSeries: PnlSeriesRecord[];
}> {
  const basePath = `users/${uid}`;
  try {
    const [alphaSnap, evalSnap, eventSnap, pnlSnap] = await Promise.all([
      getDocs(query(collection(db, `${basePath}/alphas`), where('ownerId', '==', uid), limit(300))),
      getDocs(query(collection(db, `${basePath}/evaluations`), where('ownerId', '==', uid), limit(600))),
      getDocs(query(collection(db, `${basePath}/events`), where('ownerId', '==', uid), limit(400))),
      getDocs(query(collection(db, `${basePath}/pnl_series`), where('ownerId', '==', uid), limit(150))),
    ]);

    return {
      alphas: alphaSnap.docs.map((d) => d.data() as unknown as AlphaRecord),
      evaluations: evalSnap.docs.map((d) => d.data() as unknown as EvaluationRecord),
      events: eventSnap.docs.map((d) => d.data() as unknown as AlphaEventRecord),
      pnlSeries: pnlSnap.docs.map((d) => d.data() as unknown as PnlSeriesRecord),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, basePath);
  }
}

export async function syncSnapshotToFirestore(
  uid: string,
  payload: {
    alphas: AlphaRecord[];
    evaluations: EvaluationRecord[];
    events: AlphaEventRecord[];
    pnlSeries: PnlSeriesRecord[];
  }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const [alphaSnap, evalSnap, eventSnap, pnlSnap] = await Promise.all([
      getDocs(query(collection(db, `${path}/alphas`), where('ownerId', '==', uid), limit(300))),
      getDocs(query(collection(db, `${path}/evaluations`), where('ownerId', '==', uid), limit(600))),
      getDocs(query(collection(db, `${path}/events`), where('ownerId', '==', uid), limit(400))),
      getDocs(query(collection(db, `${path}/pnl_series`), where('ownerId', '==', uid), limit(150))),
    ]);

    const existingAlphas = new Map<string, Record<string, unknown>>();
    for (const d of alphaSnap.docs) existingAlphas.set(d.id, d.data());
    const existingEvals = new Set(evalSnap.docs.map((d) => d.id));
    const existingEvents = new Set(eventSnap.docs.map((d) => d.id));
    const existingPnls = new Map<string, Record<string, unknown>>();
    for (const d of pnlSnap.docs) existingPnls.set(d.id, d.data());

    const batches: ReturnType<typeof writeBatch>[] = [];
    let current = writeBatch(db);
    let count = 0;

    const pushOp = (fn: (b: ReturnType<typeof writeBatch>) => void) => {
      if (count >= 400) {
        batches.push(current);
        current = writeBatch(db);
        count = 0;
      }
      fn(current);
      count++;
    };

    for (const a of payload.alphas.slice(0, 300)) {
      const id = sanitizeId(a.alpha_id);
      const ref = doc(db, `${path}/alphas`, id);
      const nextChecks = Array.isArray(a.checks) ? a.checks.slice(0, 40) : [];
      const nextBrainId = a.brain_alpha_id ? String(a.brain_alpha_id).slice(0, 64) : null;
      const existing = existingAlphas.get(id);

      if (!existing) {
        pushOp((b) =>
          b.set(ref, {
            ownerId: uid,
            alpha_id: id,
            expression: String(a.expression).slice(0, 1000),
            expression_hash: String(a.expression_hash || a.alpha_id).slice(0, 128),
            family: String(a.config?._wqb_family ?? a.operation ?? 'custom').slice(0, 80),
            config: a.config ?? {},
            parent_id: a.parent_id ? sanitizeId(a.parent_id, 64) : null,
            operation: String(a.operation || 'initial_generation').slice(0, 80),
            version: Math.max(1, Number(a.version) || 1),
            status: a.status,
            checks: nextChecks,
            brain_alpha_id: nextBrainId,
            created_at: String(a.created_at || new Date().toISOString()).slice(0, 64),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } else if (existing.status !== 'RETIRED') {
        const prevChecks = JSON.stringify(existing.checks ?? []);
        const changed =
          existing.status !== a.status ||
          (existing.brain_alpha_id ?? null) !== nextBrainId ||
          prevChecks !== JSON.stringify(nextChecks);
        if (changed) {
          pushOp((b) =>
            b.update(ref, {
              status: a.status,
              checks: nextChecks,
              brain_alpha_id: nextBrainId,
              updatedAt: serverTimestamp(),
            })
          );
        }
      }
    }

    for (const ev of payload.evaluations.slice(0, 500)) {
      const id = sanitizeId(ev.evaluation_id);
      if (existingEvals.has(id)) continue;
      const metrics = ev.metrics && Object.keys(ev.metrics).length > 0 ? ev.metrics : null;
      if (!metrics) continue;
      const ref = doc(db, `${path}/evaluations`, id);
      pushOp((b) =>
        b.set(ref, {
          ownerId: uid,
          evaluation_id: id,
          alpha_id: sanitizeId(ev.alpha_id),
          expression: String(ev.expression ?? '').slice(0, 1000),
          source: ev.source,
          observed_at: String(ev.observed_at || new Date().toISOString()).slice(0, 64),
          metrics,
          context: ev.context ?? {},
          createdAt: serverTimestamp(),
        })
      );
    }

    for (const e of payload.events.slice(0, 400)) {
      const id = sanitizeId(`ev_${e.event_id}_${e.alpha_id}`);
      if (existingEvents.has(id)) continue;
      const ref = doc(db, `${path}/events`, id);
      pushOp((b) =>
        b.set(ref, {
          ownerId: uid,
          event_id: Math.max(1, Number(e.event_id) || 1),
          alpha_id: sanitizeId(e.alpha_id),
          old_status: e.old_status,
          new_status: e.new_status,
          evidence: e.evidence ?? {},
          created_at: String(e.created_at || new Date().toISOString()).slice(0, 64),
          createdAt: serverTimestamp(),
        })
      );
    }

    for (const p of payload.pnlSeries.slice(0, 100)) {
      const id = sanitizeId(p.alpha_id);
      const ref = doc(db, `${path}/pnl_series`, id);
      const len = Math.min(3000, p.dates.length, p.values.length);
      const nextDates = p.dates.slice(-len);
      const nextValues = p.values.slice(-len);
      const existing = existingPnls.get(id);

      if (!existing) {
        pushOp((b) =>
          b.set(ref, {
            ownerId: uid,
            alpha_id: id,
            dates: nextDates,
            values: nextValues,
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        const prevDates = Array.isArray(existing.dates) ? existing.dates : [];
        const prevValues = Array.isArray(existing.values) ? existing.values : [];
        const changed =
          prevDates.length !== nextDates.length ||
          prevValues[prevValues.length - 1] !== nextValues[nextValues.length - 1] ||
          prevDates[prevDates.length - 1] !== nextDates[nextDates.length - 1];
        if (changed) {
          pushOp((b) =>
            b.update(ref, {
              dates: nextDates,
              values: nextValues,
              updatedAt: serverTimestamp(),
            })
          );
        }
      }
    }

    if (count > 0) batches.push(current);
    for (const b of batches) await b.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clearUserWorkspace(uid: string): Promise<void> {
  const basePath = `users/${uid}`;
  try {
    const subs = ['alphas', 'evaluations', 'events', 'pnl_series'];
    for (const sub of subs) {
      const snap = await getDocs(
        query(collection(db, `${basePath}/${sub}`), where('ownerId', '==', uid), limit(500))
      );
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, basePath);
  }
}

export async function deleteAlphasFromFirestore(uid: string, alphaIds: string[]): Promise<void> {
  if (!alphaIds.length) return;
  const basePath = `users/${uid}`;
  const removed = new Set(alphaIds.map((id) => sanitizeId(id)));
  try {
    const subs = ['alphas', 'evaluations', 'events', 'pnl_series'];
    for (const sub of subs) {
      const snap = await getDocs(
        query(collection(db, `${basePath}/${sub}`), where('ownerId', '==', uid), limit(500))
      );
      const targets = snap.docs.filter((d) => {
        const data = d.data() as Record<string, unknown>;
        const aid = typeof data.alpha_id === 'string' ? sanitizeId(data.alpha_id) : '';
        return removed.has(d.id) || (aid && removed.has(aid));
      });
      await Promise.all(targets.map((d) => deleteDoc(d.ref)));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, basePath);
  }
}

export async function saveSingleAlpha(uid: string, a: AlphaRecord): Promise<void> {
  const id = sanitizeId(a.alpha_id);
  const path = `users/${uid}/alphas/${id}`;
  const ref = doc(db, path);
  try {
    const existing = await getDoc(ref);
    const nextChecks = Array.isArray(a.checks) ? a.checks.slice(0, 40) : [];
    const nextBrainId = a.brain_alpha_id ? String(a.brain_alpha_id).slice(0, 64) : null;
    if (existing.exists()) {
      if (existing.data().status === 'RETIRED') return;
      await setDoc(
        ref,
        {
          status: a.status,
          checks: nextChecks,
          brain_alpha_id: nextBrainId,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      return;
    }
    await setDoc(ref, {
      ownerId: uid,
      alpha_id: id,
      expression: String(a.expression).slice(0, 1000),
      expression_hash: String(a.expression_hash || a.alpha_id).slice(0, 128),
      family: String(a.config?._wqb_family ?? a.operation ?? 'custom').slice(0, 80),
      config: a.config ?? {},
      parent_id: a.parent_id ? sanitizeId(a.parent_id, 64) : null,
      operation: String(a.operation || 'initial_generation').slice(0, 80),
      version: Math.max(1, Number(a.version) || 1),
      status: a.status,
      checks: nextChecks,
      brain_alpha_id: nextBrainId,
      created_at: String(a.created_at || new Date().toISOString()).slice(0, 64),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
