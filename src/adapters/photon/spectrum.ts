/**
 * The live connection to Photon: one Spectrum SDK instance that both receives
 * texts (its message stream) and sends them.
 *
 * Inbound comes from the SDK stream rather than Photon's webhooks. Webhooks
 * retry for about 30 seconds and then drop the event, while the stream is a
 * connection our own process holds and Photon replays events after a
 * reconnect. Sending needs the SDK in-process anyway, and the stream needs no
 * public URL, so local testing works without a tunnel. See docs/photon.md.
 */
import { poll, Spectrum } from '@spectrum-ts/core';
import { background, type BackgroundInput, imessage } from '@spectrum-ts/imessage';
import { z } from 'zod';
import type { PhotonTransport } from './client.js';
import type { PhotonMessage, PhotonSpace } from './inbound.js';

const MANAGEMENT_API = 'https://spectrum.photon.codes';

export interface PhotonConnection {
  transport: PhotonTransport;
  /** "shared" on the free and Pro plans, "dedicated" on Business. */
  lineType: 'shared' | 'dedicated';
  /** Every message on every line of the project, as it arrives. */
  messages: AsyncIterable<[PhotonSpace, PhotonMessage]>;
  stop(): Promise<void>;
}

const ImessageInfo = z.object({ data: z.object({ type: z.enum(['shared', 'dedicated']) }) });

/**
 * Asks Photon's management API whether the project is on the shared pool or
 * has dedicated lines. Group chats only work on dedicated lines.
 */
async function fetchLineType(
  projectId: string,
  projectSecret: string,
): Promise<'shared' | 'dedicated'> {
  const auth = Buffer.from(`${projectId}:${projectSecret}`).toString('base64');
  const response = await fetch(`${MANAGEMENT_API}/projects/${projectId}/imessage/`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!response.ok) {
    throw new Error(
      `Photon refused the project credentials (${response.status}). ` +
        'Check SPECTRUM_PROJECT_ID and SPECTRUM_PROJECT_SECRET.',
    );
  }
  return ImessageInfo.parse(await response.json()).data.type;
}

/** Connects to Photon. Throws with a readable message if the credentials are wrong. */
export async function connectPhoton(options: {
  projectId: string;
  projectSecret: string;
}): Promise<PhotonConnection> {
  const lineType = await fetchLineType(options.projectId, options.projectSecret);
  const app = await Spectrum({
    projectId: options.projectId,
    projectSecret: options.projectSecret,
    providers: [imessage.config()],
    options: { logLevel: 'warn' },
  });
  const im = imessage(app);
  // A line is only passed when we know one; on the shared pool there is none to pin.
  const params = (line: string | null) => (line ? { phone: line } : undefined);

  return {
    lineType,
    messages: im.messages as AsyncIterable<[PhotonSpace, PhotonMessage]>,
    transport: {
      async sendDirect(to, body, line) {
        const space = await im.space.create(to, params(line));
        const sent = await space.send(body);
        return sent?.id ?? null;
      },
      async sendPoll(to, title, options, line) {
        const space = await im.space.create(to, params(line));
        const sent = await space.send(poll(title, options));
        return sent?.id ?? null;
      },
      async createGroup(to, body, line) {
        const space = await im.space.create(to, params(line));
        await space.send(body);
        return space.id;
      },
      async setTyping(to, typing, line) {
        const space = await im.space.create(to, params(line));
        await (typing ? space.startTyping() : space.stopTyping());
      },
      async setBackground(to, preset, line) {
        const space = await im.space.create(to, params(line));
        // An unknown name is rejected by Photon, which the caller logs.
        await space.send(background({ preset } as Extract<BackgroundInput, { preset: string }>));
      },
      async addMember(chatId, phone, line) {
        const space = await im.space.get(chatId, params(line));
        await space.add(phone);
      },
      async removeMember(chatId, phone, line) {
        const space = await im.space.get(chatId, params(line));
        await space.remove(phone);
      },
      async sendToGroup(chatId, body, line) {
        const space = await im.space.get(chatId, params(line));
        await space.send(body);
      },
    },
    stop: () => app.stop(),
  };
}
