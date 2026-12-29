import { createRoot } from 'react-dom/client';
import { connect } from '../adapters/connect.ts';
import { App } from './App.tsx';
import './app.css';

createRoot(document.getElementById('root')!).render(
  <App connect={() => connect(window.location.origin)} />,
);
