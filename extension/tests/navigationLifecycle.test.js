import test from 'node:test';
import assert from 'node:assert/strict';

import { ERROR_CODES } from '../src/shared/actionErrors.js';
import {
  checkInspectableUrl,
  ensureContentScript,
  executeActionOnActiveTab,
  inspectActiveTab,
} from '../src/background/tabManager.js';
import { executeNavigationAction } from '../src/background/navigationManager.js';

function createChromeMock({
  initialUrl = 'chrome://newtab/',
  initialStatus = 'complete',
  tabId = 101,
  rejectInjectionError = null,
  closeTabOnGet = false,
  closeTabDuringUpdate = false,
  spaMode = false,
  pingFailsInitially = true,
  timeoutSendMessage = false,
} = {}) {
  const state = {
    tabId,
    url: initialUrl,
    status: initialStatus,
    title: 'Mock Tab',
    injectedCount: 0,
    pingCount: 0,
    closed: false,
    onUpdatedListeners: new Set(),
    onRemovedListeners: new Set(),
  };

  globalThis.chrome = {
    runtime: {
      lastError: null,
    },
    tabs: {
      onUpdated: {
        addListener: (fn) => state.onUpdatedListeners.add(fn),
        removeListener: (fn) => state.onUpdatedListeners.delete(fn),
      },
      onRemoved: {
        addListener: (fn) => state.onRemovedListeners.add(fn),
        removeListener: (fn) => state.onRemovedListeners.delete(fn),
      },
      query: async () => {
        if (state.closed) return [];
        return [
          {
            id: state.tabId,
            url: state.url,
            status: state.status,
            title: state.title,
          },
        ];
      },
      get: async (id) => {
        if (closeTabOnGet || state.closed || id !== state.tabId) {
          throw new Error(`No tab with id: ${id}.`);
        }
        return {
          id: state.tabId,
          url: state.url,
          status: state.status,
          title: state.title,
        };
      },
      update: async (id, updateProps) => {
        if (closeTabDuringUpdate) {
          state.closed = true;
          queueMicrotask(() => {
            for (const fn of state.onRemovedListeners) fn(id);
          });
          return {};
        }

        if (spaMode) {
          state.url = updateProps.url;
          state.status = 'complete';
          queueMicrotask(() => {
            for (const fn of state.onUpdatedListeners) {
              fn(id, { url: updateProps.url }, { id, url: state.url, status: 'complete' });
            }
          });
          return { id, url: state.url, status: 'complete' };
        }

        state.status = 'loading';
        state.url = updateProps.url;
        state.injectedCount = 0; // Full-page navigation clears previous content script
        queueMicrotask(() => {
          for (const fn of state.onUpdatedListeners) {
            fn(id, { status: 'loading' }, { id, url: state.url, status: 'loading' });
          }
          state.status = 'complete';
          for (const fn of state.onUpdatedListeners) {
            fn(id, { status: 'complete' }, { id, url: state.url, status: 'complete' });
          }
        });
        return { id, url: state.url, status: 'loading' };
      },
      sendMessage: (id, message, cb) => {
        if (timeoutSendMessage) {
          return; // Never invoke callback to trigger timeout
        }
        if (message.type === 'NAVIQ_CONTENT_PING') {
          state.pingCount += 1;
          if (pingFailsInitially && state.injectedCount === 0) {
            globalThis.chrome.runtime.lastError = {
              message: 'Could not establish connection. Receiving end does not exist.',
            };
            cb(undefined);
            globalThis.chrome.runtime.lastError = null;
            return;
          }
          globalThis.chrome.runtime.lastError = null;
          cb({ success: true, data: { initialized: true } });
          return;
        }
        if (message.type === 'NAVIQ_INSPECT_DOM') {
          if (state.injectedCount === 0 && pingFailsInitially) {
            globalThis.chrome.runtime.lastError = {
              message: 'Could not establish connection. Receiving end does not exist.',
            };
            cb(undefined);
            globalThis.chrome.runtime.lastError = null;
            return;
          }
          globalThis.chrome.runtime.lastError = null;
          cb({
            success: true,
            data: {
              page: { title: state.title, url: state.url, hostname: new URL(state.url).hostname },
              headings: [],
              links: [],
              buttons: [],
              inputs: [],
            },
          });
          return;
        }
        cb({ success: true, data: { ok: true } });
      },
    },
    scripting: {
      executeScript: async ({ target }) => {
        if (rejectInjectionError) {
          throw new Error(rejectInjectionError);
        }
        if (state.closed || target.tabId !== state.tabId) {
          throw new Error(`No tab with id: ${target.tabId}`);
        }
        state.injectedCount += 1;
        return [{ result: true }];
      },
    },
  };

  return state;
}

test('Step 2: checkInspectableUrl distinguishes restricted URLs, missing URLs, and ordinary HTTP/HTTPS URLs', () => {
  assert.equal(checkInspectableUrl('chrome://newtab').code, ERROR_CODES.RESTRICTED_BROWSER_PAGE);
  assert.equal(checkInspectableUrl('chrome://settings').code, ERROR_CODES.RESTRICTED_BROWSER_PAGE);
  assert.equal(checkInspectableUrl('chrome-extension://abcdef/popup.html').code, ERROR_CODES.RESTRICTED_BROWSER_PAGE);
  assert.equal(checkInspectableUrl('https://chromewebstore.google.com/').code, ERROR_CODES.RESTRICTED_BROWSER_PAGE);

  const missing = checkInspectableUrl('');
  assert.equal(missing.allowed, false);
  assert.equal(missing.code, ERROR_CODES.TAB_UNAVAILABLE);

  const httpRes = checkInspectableUrl('http://localhost:3000');
  assert.equal(httpRes.allowed, true);
  assert.equal(httpRes.code, null);

  const httpsRes = checkInspectableUrl('https://www.google.com');
  assert.equal(httpsRes.allowed, true);
  assert.equal(httpsRes.code, null);
});

test('Scenario 1: Start from chrome://newtab, navigate to Google, then inspect Google', async () => {
  const mockState = createChromeMock({ initialUrl: 'chrome://newtab/' });

  const navResult = await executeNavigationAction({
    actionId: 'nav-google-1',
    type: 'navigate',
    parameters: { url: 'https://www.google.com' },
  });

  assert.equal(navResult.success, true);
  assert.equal(navResult.verified, true);
  assert.equal(navResult.details.currentUrl, 'https://www.google.com/');
  assert.equal(navResult.details.contentScriptReady, true);
  assert.equal(mockState.injectedCount, 1);

  const inspection = await inspectActiveTab();
  assert.equal(inspection.page.url, 'https://www.google.com/');
  assert.equal(inspection.page.hostname, 'www.google.com');
});

test('Scenario 2 & 4: Start from ordinary website, full-page navigate to another HTTPS website, then inspect it', async () => {
  const mockState = createChromeMock({ initialUrl: 'https://example.com/' });

  const navResult = await executeNavigationAction({
    actionId: 'nav-react-2',
    type: 'navigate',
    parameters: { url: 'https://react.dev' },
  });

  assert.equal(navResult.success, true);
  assert.equal(navResult.details.navigationMode, 'full');
  assert.equal(navResult.details.contentScriptReady, true);
  assert.equal(mockState.injectedCount, 1);

  const inspection = await inspectActiveTab();
  assert.equal(inspection.page.url, 'https://react.dev/');
});

test('Scenario 3: Navigate to GitHub and inspect its page', async () => {
  createChromeMock({ initialUrl: 'https://www.google.com/' });

  const navResult = await executeNavigationAction({
    actionId: 'nav-github-3',
    type: 'navigate',
    parameters: { url: 'https://github.com' },
  });

  assert.equal(navResult.success, true);
  const inspection = await inspectActiveTab();
  assert.equal(inspection.page.hostname, 'github.com');
});

test('Scenario 5: Inspect a page after an SPA route change without duplicate injection', async () => {
  const mockState = createChromeMock({
    initialUrl: 'https://react.dev/',
    spaMode: true,
    pingFailsInitially: false,
  });
  mockState.injectedCount = 1; // Already injected on initial SPA load

  const navResult = await executeNavigationAction({
    actionId: 'nav-spa-5',
    type: 'navigate',
    parameters: { url: 'https://react.dev/learn' },
  });

  assert.equal(navResult.success, true);
  assert.equal(navResult.details.navigationMode, 'spa');
  assert.equal(mockState.injectedCount, 1); // Did NOT re-inject unnecessarily

  const inspection = await inspectActiveTab();
  assert.equal(inspection.page.url, 'https://react.dev/learn');
});

test('Scenario 6: Restricted Chrome page reports RESTRICTED_BROWSER_PAGE and never injects scripts', async () => {
  const mockState = createChromeMock({ initialUrl: 'chrome://settings/' });

  await assert.rejects(
    () => inspectActiveTab(),
    (err) => err.code === ERROR_CODES.RESTRICTED_BROWSER_PAGE
  );
  assert.equal(mockState.injectedCount, 0);

  const execRes = await executeActionOnActiveTab({
    actionId: 'click-restricted-6',
    type: 'click',
    target: { text: 'Settings' },
  });
  assert.equal(execRes.success, false);
  assert.equal(execRes.error.code, ERROR_CODES.RESTRICTED_BROWSER_PAGE);
  assert.equal(mockState.injectedCount, 0);
});

test('Scenario 7: Closed tab during inspection reports TAB_UNAVAILABLE instead of RESTRICTED_BROWSER_PAGE', async () => {
  createChromeMock({ initialUrl: 'https://www.google.com/', closeTabOnGet: true });

  await assert.rejects(
    () => inspectActiveTab(),
    (err) => err.code === ERROR_CODES.TAB_UNAVAILABLE
  );
});

test('Error classification: missing host permission reports HOST_PERMISSION_MISSING', async () => {
  createChromeMock({
    initialUrl: 'https://www.google.com/',
    rejectInjectionError:
      'Cannot access contents of url "https://www.google.com/". Extension manifest must request permission to access this host.',
  });

  await assert.rejects(
    () => ensureContentScript(101),
    (err) => err.code === ERROR_CODES.HOST_PERMISSION_MISSING
  );
});
