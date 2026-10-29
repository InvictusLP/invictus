// A pool by its identity: the path of its API, the topic of its live state, and its row in a list the tab already read.
import type { PoolSummary, Subject } from '@invictus/contracts';
import { poolPartsOf as partsOf, poolKeyOf } from '@/lib/pool-key';

export { poolKeyOf };

type Identity = PoolSummary['identity'];
/** The pool as an operation's subject. */
export const poolSubject = (identity: Identity): Subject => ({ type: 'pool', id: poolKeyOf(identity) });
/** The path of the pool under `/v1/pools`. */
export const poolPath = (identity: Identity) => `/v1/pools/${partsOf(identity).map(encodeURIComponent).join('/')}`;
/** The topic of the pool's live state. */
export const poolTopic = (identity: Identity) => `pool/${poolKeyOf(identity)}`;
