// client/src/App.jsx
import { useEffect, useState } from 'react';
import DashboardPage from './components/dashboard';
import { usePlayerStore } from './store/playerStore';
import LoginPage from './components/login';
import { NODE_BASE } from './services/arcApi';

const SESSION_CHECK_TIMEOUT_MS = 4000;

function App() {
  const { accessToken, setTokens } = usePlayerStore();
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const access_token = params.get('access_token');
    const expires_in = params.get('expires_in');

    if (access_token && expires_in) {
      const parsedExpires = Number.parseInt(expires_in, 10);
      Promise.resolve().then(() => {
        setTokens(access_token, Number.isFinite(parsedExpires) ? parsedExpires : 3600);
        window.history.replaceState({}, document.title, '/');
        setCheckingSession(false);
      });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SESSION_CHECK_TIMEOUT_MS);

    // Fire-and-forget warm-up ping so Render wakes up in the background if cold.
    fetch(`${NODE_BASE}/health`, { method: 'GET' }).catch(() => {});

    fetch(`${NODE_BASE}/refresh`, {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (data?.access_token) {
          setTokens(data.access_token, Number(data.expires_in) || 3600);
        }
      })
      .catch(() => {
        // No active session or backend still waking up — fall through to LoginPage.
      })
      .finally(() => {
        clearTimeout(timeoutId);
        setCheckingSession(false);
      });

    return () => {
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [setTokens]);

  if (checkingSession) {
    return (
      <div style={loaderStyles.page}>
        <div style={loaderStyles.badge}>AI DJ SYSTEM</div>
        <h1 style={loaderStyles.title}>Arc-Stream</h1>
        <div style={loaderStyles.statusRow}>
          <span className="prompt-spinner" />
          <span>Connecting to Arc-Stream…</span>
        </div>
      </div>
    );
  }

  return accessToken ? <DashboardPage /> : <LoginPage />;
}

const loaderStyles = {
  page: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    gap: 18,
    background: '#090910',
    color: '#9ca3af',
    padding: '0 24px',
    boxSizing: 'border-box',
  },
  badge: {
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '3px',
    color: '#1DB954',
    border: '1px solid #1DB954',
    padding: '4px 12px',
    borderRadius: 20,
  },
  title: {
    margin: 0,
    fontSize: 48,
    fontWeight: 800,
    color: '#f3f4f6',
    letterSpacing: '-1.5px',
  },
  statusRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    fontSize: 14,
    color: '#9ca3af',
  },
};

export default App;
