import type { LiveClientMessage, LiveServerMessage } from '@invictus/contracts';

/** One connection: it delivers server messages and sends client messages. */
export type LiveTransport = {
  send: (message: LiveClientMessage) => void;
  close: () => void;
};
export type LiveTransportFactory = (handlers: {
  onOpen: () => void;
  onMessage: (message: LiveServerMessage) => void;
  /** The connection ended, by an error or by the server. */
  onClose: () => void;
}) => LiveTransport;
