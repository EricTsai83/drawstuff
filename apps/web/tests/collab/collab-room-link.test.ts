// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildRoomInviteUrl,
  COLLABORATION_ROOM_PARAM,
  readRoomIdFromUrl,
  stripLegacyRoomKeyFragment,
  pendingRoomInvite,
  rememberInviteForSignIn,
} from "@/lib/collab/room-link";

import {
  createAuthorityRoomBackend,
  type AuthorityApi,
} from "@/lib/collab/authority-client";

const ROOM_ID = "room-alpha";
const BASE_URL = "https://drawstuff.example/editor?tab=scenes#leftover";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
});

describe("collaboration invitation links", () => {
  it.each([true, false])(
    "redeems before metadata reads and strips the code (login redirect: %s)",
    async (redirect) => {
      const token = crypto.randomUUID();
      const url = buildRoomInviteUrl({
        currentUrl: window.location.href,
        roomId: ROOM_ID,
        inviteToken: token,
      });
      window.history.replaceState(null, "", url);
      expect(window.location.search).toBe("?collab-room=room-alpha");
      expect(window.location.hash).toBe("#invite=" + token);
      const roomId = readRoomIdFromUrl(url)!;
      if (redirect) {
        const callback = new URL(url);
        rememberInviteForSignIn(callback);
        expect(callback.search).not.toContain(token);
        window.history.replaceState(null, "", window.location.search);
        expect(pendingRoomInvite(roomId)).toBeUndefined();
        window.history.replaceState(null, "", callback.search);
      }
      expect(pendingRoomInvite(roomId)).toBe(token);
      const actions: string[] = [];
      const execute: AuthorityApi["execute"] = async (request) => {
        actions.push(request.action);
        if (request.action === "join") {
          expect(request.inviteToken).toBe(token);
          return {
            operationId: request.operationId,
            status: "enforced",
            authRevision: 2,
            authorityEpoch: 1,
            projectionPending: false,
            role: "viewer",
          };
        }
        return {
          roomId,
          state: "ready",
          role: "viewer",
          sceneId: null,
          label: "",
          linkRole: "none",
          authRevision: 2,
          authorityEpoch: 1,
          initializationDeadline: 1,
        };
      };
      const backend = createAuthorityRoomBackend({
        execute,
        identity: async () => ({
          proof: "proof",
          relayUrl: "wss://example.com",
          expiresAt: 1,
        }),
      });
      const initialRoom = await backend.getRoom({ roomId });
      expect(window.location.hash).toBe("");
      expect(window.location.search).toBe("?collab-room=room-alpha");
      expect(pendingRoomInvite(roomId)).toBeUndefined();
      await backend.joinRoom({ roomId, initialRoom });
      expect(actions).toEqual(["join", "get-state"]);
      await backend.joinRoom({ roomId });
      expect(actions).toEqual(["join", "get-state", "get-state"]);
    },
  );

  it("keeps sign-in available when session storage rejects writes", () => {
    window.history.replaceState(
      null,
      "",
      "?collab-room=room-alpha#invite=" + crypto.randomUUID(),
    );
    const callback = new URL(window.location.href);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("Quota exceeded");
      });
    try {
      rememberInviteForSignIn(callback);
      expect(callback.search).toBe("?collab-room=room-alpha");
    } finally {
      write.mockRestore();
    }
  });

  it("builds an existing member URL without a code", () => {
    const url = buildRoomInviteUrl({ currentUrl: BASE_URL, roomId: ROOM_ID });
    expect(url).toBe(
      `https://drawstuff.example/editor?${COLLABORATION_ROOM_PARAM}=${ROOM_ID}`,
    );
    expect(new URL(url).hash).toBe("");
  });

  it("reads the room id back and ignores an old key fragment", () => {
    expect(
      readRoomIdFromUrl(
        `https://drawstuff.example/?${COLLABORATION_ROOM_PARAM}=${ROOM_ID}#collab-key=abc`,
      ),
    ).toBe(ROOM_ID);
    expect(readRoomIdFromUrl("https://drawstuff.example/")).toBeNull();
    expect(
      readRoomIdFromUrl(
        `https://drawstuff.example/?${COLLABORATION_ROOM_PARAM}=room%2F..%2Fa`,
      ),
    ).toBeNull();
  });

  it("strips an old `#collab-key=` fragment from the address bar", () => {
    window.history.replaceState(
      null,
      "",
      `/editor?${COLLABORATION_ROOM_PARAM}=${ROOM_ID}#collab-key=abc`,
    );
    stripLegacyRoomKeyFragment();
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe(
      `?${COLLABORATION_ROOM_PARAM}=${ROOM_ID}`,
    );
  });

  it("leaves unrelated fragments alone", () => {
    window.history.replaceState(null, "", "/editor#zoom=2");
    stripLegacyRoomKeyFragment();
    expect(window.location.hash).toBe("#zoom=2");
  });
});
