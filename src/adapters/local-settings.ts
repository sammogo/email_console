import firebaseConfig from '../../firebase.json';

/** The local mode. A "demo-" project can never reach real Firebase. */
export const LOCAL_SETTINGS = { projectId: 'demo-email-console', apiKey: 'local' };
export const emulators = firebaseConfig.emulators;
