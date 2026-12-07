export type UploadTicket = {
  uploadUrl: string;
  headers?: Record<string, string>;
  resumable?: boolean;
};

export async function sendUpload(ticket: UploadTicket, body: Blob): Promise<void> {
  if (ticket.resumable) {
    const start = await fetch(ticket.uploadUrl, {
      method: "POST",
      headers: {
        ...(ticket.headers ?? {}),
        "x-goog-resumable": "start",
      },
    });
    if (!start.ok) {
      throw new Error("Lähetystä ei voitu aloittaa.");
    }
    const session = start.headers.get("location");
    if (!session) {
      throw new Error("Lähetystä ei voitu aloittaa.");
    }
    const sent = await fetch(session, {
      method: "PUT",
      headers: ticket.headers,
      body,
    });
    if (!sent.ok) {
      throw new Error("Lähetys epäonnistui.");
    }
    return;
  }

  const sent = await fetch(ticket.uploadUrl, {
    method: "PUT",
    headers: ticket.headers,
    body,
  });
  if (!sent.ok) {
    const failed = (await sent.json().catch(() => ({}))) as { error?: string };
    throw new Error(failed.error ?? "Lähetys epäonnistui.");
  }
}
