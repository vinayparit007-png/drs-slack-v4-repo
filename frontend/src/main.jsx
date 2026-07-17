import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './lib/auth.jsx';
import { EmergencyProvider } from './lib/emergencies.jsx';
import { IntakeOverlayProvider } from './lib/intakeOverlay.jsx';
import { ToastProvider } from './components/Toast.jsx';
import './index.css';

const API_BASE = import.meta.env.VITE_API_URL || '';

// This is a public demo — the login screen hands out working credentials, so
// any visitor can create/edit/delete data. Reset the backend to its seeded
// baseline before the app ever renders, so every fresh page load (refresh)
// starts clean. Runs ahead of React mounting so no component can fetch stale
// data mid-reset; fails open (renders anyway) if the backend is unreachable
// or slow, rather than leaving visitors stuck on a blank page.
async function resetDemoThenRender() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    await fetch(`${API_BASE}/api/demo/reset`, { method: 'POST', signal: controller.signal });
  } catch {
    // Fail open — render with whatever data currently exists.
  } finally {
    clearTimeout(timeout);
  }

  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <BrowserRouter>
        <AuthProvider>
          <EmergencyProvider>
            <ToastProvider>
              <IntakeOverlayProvider>
                <App />
              </IntakeOverlayProvider>
            </ToastProvider>
          </EmergencyProvider>
        </AuthProvider>
      </BrowserRouter>
    </React.StrictMode>
  );
}

resetDemoThenRender();
