/** Mailpit's API (the development SMTP server of the stack, infra/README.md). */
import { config } from './config.js';
import { eventually } from './wait.js';

export interface MailSummary {
  readonly ID: string;
  readonly Subject: string;
  readonly Created: string;
  readonly To: readonly { readonly Address: string }[];
}

export interface MailMessage extends MailSummary {
  readonly Text: string;
  readonly HTML: string;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${config.mailpitUrl}${path}`, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok)
    throw new Error(
      `Mailpit ${path}: ${response.status} ${await response.text()}`,
    );
  return (await response.json()) as T;
}

/** Messages addressed to `address`, newest first. */
export async function messagesTo(address: string): Promise<MailSummary[]> {
  const query = encodeURIComponent(`to:"${address}"`);
  const result = await getJson<{ messages: MailSummary[] }>(
    `/api/v1/search?query=${query}&limit=50`,
  );
  return result.messages.filter((m) =>
    m.To.some((to) => to.Address.toLowerCase() === address.toLowerCase()),
  );
}

export function message(id: string): Promise<MailMessage> {
  return getJson<MailMessage>(`/api/v1/message/${id}`);
}

/** Waits for a message to `address` whose subject or text matches, and returns it. */
export async function waitForMail(
  address: string,
  match: (message: MailMessage) => boolean = () => true,
  timeoutMs?: number,
): Promise<MailMessage> {
  return eventually(
    async () => {
      for (const summary of await messagesTo(address)) {
        const full = await message(summary.ID);
        if (match(full)) return full;
      }
      return undefined;
    },
    {
      what: `an e-mail to ${address}`,
      intervalMs: 1000,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  );
}

/** The `#token=…` fragment of an auth link (reset / invitation) in a message. */
export function linkToken(mail: MailMessage): string {
  const match = /#token=([A-Za-z0-9_\-.~%]+)/.exec(
    `${mail.Text}\n${mail.HTML}`,
  );
  if (!match?.[1])
    throw new Error(
      `no #token= link in "${mail.Subject}": ${mail.Text.slice(0, 400)}`,
    );
  return decodeURIComponent(match[1]);
}
