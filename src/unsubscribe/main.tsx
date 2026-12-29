import { createRoot } from 'react-dom/client';
import { connectPublic } from '../adapters/connect-public.ts';
import { FirebaseLinkRequests } from '../adapters/firebase-link-requests.ts';
import { UnsubscribePage } from './UnsubscribePage.tsx';
import './unsubscribe.css';

const requests = new FirebaseLinkRequests(connectPublic);
createRoot(document.getElementById('root')!).render(<UnsubscribePage requests={requests} />);
