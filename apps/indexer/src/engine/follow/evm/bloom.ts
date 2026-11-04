import { bloomBits, bloomHas } from '@invictus/chains';
import { keccak256 } from 'viem';

/** Whether a header's `logsBloom` may hold a log of any of the topics: a miss is certain, a hit may be false. */
export function createTopicFilter(topics: readonly string[]): (logsBloom: string) => boolean {
  const bits = topics.map((topic) => bloomBits(keccak256(topic as `0x${string}`)));
  return (logsBloom) => bits.some((topicBits) => bloomHas(logsBloom, topicBits));
}
