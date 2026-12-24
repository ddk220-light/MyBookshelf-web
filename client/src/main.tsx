import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AnonymousWebApp } from './v2/App';
import { clearLegacyBrowserState } from './v2/legacyCleanup';
import { startAnalytics } from './v2/analytics';
import { trackEvent } from './v2/googleTag';
import { startLanguage } from './v2/i18n';
import { PageSearchAddress } from './v2/pageSearch';
import './v2/i18n/indic.css';
import { moveLegacyLinkToken } from './v2/auth/linkToken';
import { startInstallPrompt } from './v2/installPrompt';
import './v2/reader.css';
import './v2/ui/account/account.css';

// The retired account site could have left only an auth flash, a same-origin
// service worker, or its caches. This migration does not touch anonymous state.
void clearLegacyBrowserState();
moveLegacyLinkToken();
// Cookieless page visits, only when the build turns them on (VITE_ANALYTICS_ENABLED);
// with it off the loader is not even in the bundle.
if (import.meta.env.VITE_ANALYTICS_ENABLED === 'true') startAnalytics();
// Android Chrome's install prompt, held for the home-screen nudge (it can fire before the first render).
startInstallPrompt();

// The reader's language (?lang=, then the stored choice) is loaded before the
// first render, so a Tamil or Hindi reader never sees English first. English
// needs no load; anything that fails leaves English.
void startLanguage({ track: trackEvent }).finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      {/* URL-backed controls update synchronously; BookLink owns the optional visual transition. */}
      <BrowserRouter useTransitions={false}>
        {/* A search typed on a library page leaves the address at the first render, before the account check. */}
        <PageSearchAddress />
        <AnonymousWebApp />
      </BrowserRouter>
    </React.StrictMode>,
  );
});
