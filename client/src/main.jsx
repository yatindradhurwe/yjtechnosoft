import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { Toaster } from 'react-hot-toast';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { SiteProvider } from './context/SiteContext';
import { ConfirmProvider } from './components/ui';
import ErrorBoundary, { reportClientError } from './components/ErrorBoundary';
import './index.css';

// script errors outside React rendering (event handlers, timers) also go to the server log
window.addEventListener('error', (e) => {
  if (e.filename && !e.filename.startsWith(window.location.origin)) return; // browser extensions
  reportClientError(e.error || e.message);
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <HelmetProvider>
      <BrowserRouter>
        <SiteProvider>
          <AuthProvider>
            <ConfirmProvider>
              <ErrorBoundary>
                <App />
              </ErrorBoundary>
              <Toaster position="top-right" toastOptions={{ style: { borderRadius: 12, fontSize: 14 }, success: { iconTheme: { primary: '#1d6fb8', secondary: '#fff' } } }} />
            </ConfirmProvider>
          </AuthProvider>
        </SiteProvider>
      </BrowserRouter>
    </HelmetProvider>
  </React.StrictMode>
);
