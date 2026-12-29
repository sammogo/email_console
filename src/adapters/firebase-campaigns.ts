import { collection, getDocsFromServer, query, where, type Firestore } from 'firebase/firestore';
import {
  readCounts,
  type CampaignCounts,
  type CampaignStore,
} from '../modules/campaigns/counts.ts';

/** `campaigns/{id}` holds a campaign, with its `status` and, once it is confirmed, its `counts`. */
export class FirebaseCampaigns implements CampaignStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async runningCounts(): Promise<CampaignCounts[]> {
    const { docs } = await getDocsFromServer(
      query(collection(this.#database, 'campaigns'), where('status', '==', 'running')),
    );
    return docs.map((entry) => readCounts(entry.data()['counts']));
  }
}
