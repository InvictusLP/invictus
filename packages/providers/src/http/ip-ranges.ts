import { BlockList, isIP } from 'node:net';

/** Every range a request to a third party never targets: private, loopback, link-local, multicast, reserved. */
const BLOCKED_V4 = [
  '0.0.0.0/8', // this network
  '10.0.0.0/8', // private
  '100.64.0.0/10', // carrier-grade NAT, also a cloud metadata address
  '127.0.0.0/8', // loopback
  '169.254.0.0/16', // link-local, cloud metadata
  '172.16.0.0/12', // private
  '192.0.0.0/24', // protocol assignments
  '192.0.2.0/24', // documentation
  '192.88.99.0/24', // 6to4 relay
  '192.168.0.0/16', // private
  '198.18.0.0/15', // benchmarking
  '198.51.100.0/24', // documentation
  '203.0.113.0/24', // documentation
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // reserved, broadcast
] as const;

const BLOCKED_V6 = [
  '::/128', // unspecified
  '::1/128', // loopback
  '::ffff:0:0/96', // IPv4-mapped: the embedded address is not checked, the form is refused
  '64:ff9b::/96', // NAT64
  '100::/64', // discard
  '2001::/32', // Teredo
  '2001:db8::/32', // documentation
  '2002::/16', // 6to4
  'fc00::/7', // unique local, cloud metadata
  'fe80::/10', // link-local
  'fec0::/10', // site-local
  'ff00::/8', // multicast
] as const;

// Two lists: a list holding an IPv4-mapped IPv6 range would also match every IPv4 address.
const list = (ranges: readonly string[], family: 'ipv4' | 'ipv6') => {
  const blocked = new BlockList();
  for (const range of ranges) {
    const [network = '', prefix = ''] = range.split('/');
    blocked.addSubnet(network, Number(prefix), family);
  }
  return blocked;
};

const blockedV4 = list(BLOCKED_V4, 'ipv4');
const blockedV6 = list(BLOCKED_V6, 'ipv6');

/** True for an address in a blocked range and for any text that is not an IP address: unproven means refused. */
export const isBlockedAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) return blockedV4.check(address, 'ipv4');
  if (family === 6) return blockedV6.check(address, 'ipv6');
  return true;
};
