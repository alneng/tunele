import axios from "axios";
import AuthService from "@/services/auth.services";
import { SessionService } from "@/lib/session.service";
import { consumeOIDCState } from "@/utils/oidc.utils";
import { repos } from "@/db";
import type { MockRepos } from "@test/helpers/mockRepos";
import { MOCK_SESSION_ID, TEST_USER_IDENTITY } from "@test/fixtures/session.fixtures";
import { createStoredOIDCData, TEST_NONCE, TEST_STATE } from "@test/fixtures/oidc.fixtures";

const mockVerifyIdToken = jest.fn();

jest.mock("@/db", () => jest.requireActual("@test/helpers/mockRepos").mockRepos());
jest.mock("axios");
jest.mock("google-auth-library", () => ({
  OAuth2Client: jest.fn(() => ({ verifyIdToken: mockVerifyIdToken })),
}));
jest.mock("@/utils/oidc.utils");
jest.mock("@/lib/session.service");
jest.mock("@/lib/logger");

const mockedRepos = repos as unknown as MockRepos;

describe("AuthService.authenticateWithCode", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(consumeOIDCState).mockResolvedValue(createStoredOIDCData());
    jest.mocked(axios.post).mockResolvedValue({
      data: { id_token: "id-token", refresh_token: "refresh-token" },
    });
    mockVerifyIdToken.mockResolvedValue({
      getPayload: () => ({
        sub: TEST_USER_IDENTITY.sub,
        email: TEST_USER_IDENTITY.email,
        name: TEST_USER_IDENTITY.name,
        nonce: TEST_NONCE,
      }),
    });
    jest
      .mocked(SessionService.createSession)
      .mockResolvedValue({ sessionId: MOCK_SESSION_ID, expiresIn: 3600 });
  });

  it("records the login before creating the session that references the user", async () => {
    const result = await AuthService.authenticateWithCode(
      "code",
      TEST_STATE,
      TEST_NONCE,
      "verifier",
    );

    expect(result).toEqual({ sessionId: MOCK_SESSION_ID, expiresIn: 3600 });
    expect(mockedRepos.users.upsert).toHaveBeenCalledWith({
      googleSub: TEST_USER_IDENTITY.sub,
      email: TEST_USER_IDENTITY.email,
    });
    expect(mockedRepos.users.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(SessionService.createSession).mock.invocationCallOrder[0],
    );
  });
});
