import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Wurzelelement #root fehlt.');
createRoot(root).render(<App />);
