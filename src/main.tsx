import { createRoot } from 'react-dom/client';
import { SettingsProvider } from './settings';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <SettingsProvider>
    <App />
  </SettingsProvider>,
);

// ทำให้เปิดได้แม้ไม่มีเน็ต (หลังจากเปิดครั้งแรกแล้ว)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
