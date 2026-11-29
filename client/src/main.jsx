import { Component } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { boot } from './lib/store.js';

/** Never leave a blank screen: show what went wrong and a way out. */
class Guard extends Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error('Klei crashed', err, info?.componentStack); }
  render() {
    const { err } = this.state;
    if (!err) return this.props.children;
    return (
      <div className="crash">
        <h2>Klei hit a problem</h2>
        <p>Your messages are safe on this phone. Try reloading.</p>
        <button className="btn" onClick={() => location.reload()}>Reload</button>
        <pre>{String(err?.stack || err).slice(0, 900)}</pre>
      </div>
    );
  }
}

boot().catch((e) => console.error('Klei boot failed', e));
createRoot(document.getElementById('root')).render(<Guard><App /></Guard>);
