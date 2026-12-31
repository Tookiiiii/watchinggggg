import crypto from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getFirebaseAdminApp(projectId) {
  if (getApps().length > 0) {
    return getApps()[0];
  }
  return initializeApp(projectId ? { projectId } : undefined);
}

export function isAuthRequired(config) {
  if (config.monitorAuthMode === 'firebase') return true;
  return Boolean(config.monitorPassword && config.monitorPassword.length > 0);
}

export async function getMonitorAuthResult(req, config, options = {}) {
  if (options.bypassAuth || !isAuthRequired(config)) {
    return { authorized: true, status: 200, user: null };
  }

  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (config.monitorAuthMode === 'firebase') {
    if (!token) {
      return { authorized: false, status: 401, error: 'Unauthorized', user: null };
    }
    try {
      const app = getFirebaseAdminApp(config.firestoreProjectId || config.firebaseConfig?.projectId);
      const decoded = await getAuth(app).verifyIdToken(token);
      const email = String(decoded.email || '').trim().toLowerCase();
      const verified = decoded.email_verified === true;
      const adminEmail = String(config.adminEmail || '').trim().toLowerCase();

      if (!verified || (adminEmail && email !== adminEmail)) {
        return {
          authorized: false,
          status: 403,
          error: 'Forbidden',
          user: { email }
        };
      }

      return {
        authorized: true,
        status: 200,
        user: {
          uid: decoded.uid,
          email,
          name: decoded.name || '',
          picture: decoded.picture || ''
        }
      };
    } catch {
      return { authorized: false, status: 401, error: 'Unauthorized', user: null };
    }
  }

  if (token && timingSafeEqualString(token, config.monitorPassword)) {
    return { authorized: true, status: 200, user: null };
  }

  return { authorized: false, status: 401, error: 'Unauthorized', user: null };
}

export async function isMonitorAuthorized(req, config, options = {}) {
  const result = await getMonitorAuthResult(req, config, options);
  return result.authorized;
}
