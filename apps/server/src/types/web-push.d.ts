// The parts of `web-push` (which brings no types) that the server uses: it
// builds the encrypted message and the signed VAPID header; sending is ours.
declare module "web-push" {
  export interface PushSubscriptionData {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }
  export interface RequestDetails {
    method: string;
    headers: Record<string, string | number>;
    body: Buffer | null;
    endpoint: string;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function generateRequestDetails(
    subscription: PushSubscriptionData,
    payload?: string | Buffer | null,
    options?: {
      vapidDetails?: { subject: string; publicKey: string; privateKey: string };
      TTL?: number;
      urgency?: "very-low" | "low" | "normal" | "high";
      topic?: string;
    },
  ): RequestDetails;
}
