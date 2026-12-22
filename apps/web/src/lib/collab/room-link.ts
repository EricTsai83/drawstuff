import { z } from "zod";
import { roomIdSchema, type RoomId } from "@drawstuff/collaboration/protocol";

/** The room id is a locator. Only the optional fragment can grant membership. */
export const COLLABORATION_ROOM_PARAM = "collab-room";

/** Fragment older links carried; ignored and stripped when seen. */
const LEGACY_ROOM_KEY_FRAGMENT = "collab-key";

/**
 * Builds the shareable invitation link. Any pre-existing query and fragment on
 * `currentUrl` are dropped so an unrelated parameter cannot ride along.
 */
export function buildRoomInviteUrl(options: {
  currentUrl: string;
  roomId: string;
  inviteToken?: string;
}): string {
  const url = new URL(options.currentUrl);
  url.search = "";
  url.hash = "";
  url.searchParams.set(COLLABORATION_ROOM_PARAM, options.roomId);
  if (options.inviteToken) url.hash = "invite=" + options.inviteToken;
  return url.toString();
}

/** Reads the room id from a URL's query string; `null` when absent or malformed. */
export function readRoomIdFromUrl(url: string | URL): RoomId | null {
  return (
    roomIdSchema.safeParse(
      new URL(url).searchParams.get(COLLABORATION_ROOM_PARAM),
    ).data ?? null
  );
}

/**
 * Removes an old `#collab-key=…` fragment from the address bar. Uses
 * `history.replaceState`, so no navigation or request happens.
 */
export function stripLegacyRoomKeyFragment(): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has(LEGACY_ROOM_KEY_FRAGMENT)) return;
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
}

const SIGN_IN_INVITE = "drawstuff:sign-in-invite";

const RESUME_PARAM = "collab-resume";

const signInInviteSchema = z.object({
  roomId: roomIdSchema,
  token: z.uuidv4(),
  resume: z.uuidv4(),
  expiresAt: z.number(),
});

function fragmentToken() {
  return z
    .uuidv4()
    .safeParse(new URLSearchParams(window.location.hash.slice(1)).get("invite"))
    .data;
}

/** Keep the bearer code out of the OAuth callback and server request URLs. */
export function rememberInviteForSignIn(url: URL) {
  const roomId = readRoomIdFromUrl(url);
  const token = fragmentToken();
  if (!roomId || !token) return;
  try {
    const resume = crypto.randomUUID();
    window.sessionStorage.setItem(
      SIGN_IN_INVITE,
      JSON.stringify({
        roomId,
        token,
        resume,
        expiresAt: Date.now() + 15 * 60_000,
      }),
    );
    // Only this login callback can resume the invitation. Opening a plain room
    // URL after cancelling sign-in must never redeem a stored code.
    url.searchParams.set(RESUME_PARAM, resume);
  } catch {
    // Allow sign-in even if storage is blocked. Reopening the link then works.
    url.searchParams.delete(RESUME_PARAM);
  }
}

export function pendingRoomInvite(roomId: RoomId): string | undefined {
  if (
    typeof window === "undefined" ||
    readRoomIdFromUrl(window.location.href) !== roomId
  )
    return;
  const token = fragmentToken();
  if (token) return token;
  const resume = new URLSearchParams(window.location.search).get(RESUME_PARAM);
  if (!resume) return;
  try {
    const saved = window.sessionStorage.getItem(SIGN_IN_INVITE);
    if (saved) {
      const invite = signInInviteSchema.safeParse(
        JSON.parse(saved) as unknown,
      ).data;
      if (
        invite?.roomId === roomId &&
        invite.resume === resume &&
        invite.expiresAt > Date.now()
      )
        return invite.token;
    }
  } catch {
    // Ordinary room URLs work even when storage is disabled.
  }
}

export function clearRoomInvite(roomId: RoomId, token: string) {
  if (pendingRoomInvite(roomId) !== token) return;
  const url = new URL(window.location.href);
  if (fragmentToken() === token) url.hash = "";
  url.searchParams.delete(RESUME_PARAM);
  window.history.replaceState(window.history.state, "", url);
  try {
    window.sessionStorage.removeItem(SIGN_IN_INVITE);
  } catch {
    // No OAuth handoff to clear.
  }
}
