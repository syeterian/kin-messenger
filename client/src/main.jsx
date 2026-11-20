import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { boot } from './lib/store.js';

boot();
createRoot(document.getElementById('root')).render(<App />);
