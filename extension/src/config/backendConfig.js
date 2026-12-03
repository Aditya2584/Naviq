/**
 * Centralized backend connection configuration for the Naviq Chrome Extension.
 * Override at build time with VITE_NAVIQ_BACKEND_URL (e.g. https://api.example.com).
 */

const DEFAULT_DEV_BACKEND_URL = 'http://localhost:5000';

function resolveBackendBaseUrl() {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_NAVIQ_BACKEND_URL
      ? String(import.meta.env.VITE_NAVIQ_BACKEND_URL).trim()
      : '';

  const rawUrl = configured || DEFAULT_DEV_BACKEND_URL;
  return rawUrl.replace(/\/+$/, '');
}

export const BACKEND_CONFIG = {
  baseUrl: resolveBackendBaseUrl(),
  requestTimeoutMs: 6000,
  socketConnectTimeoutMs: 8000,
};
