import { createPasswordAuthenticator } from "./authenticate-password.js";
import { createAuthenticationRouter } from "./authentication-router.js";
import { createPasswordCredentialRepository } from "./password-credential-repository.js";
import { hashPassword, verifyPassword } from "./password.js";
import { createSessionCookieManager } from "./session-cookie.js";
import { createSessionRepository } from "./session-repository.js";
import { createSessionService } from "./session-service.js";

const dummyPassword = "finmark-dummy-password-not-used";

export async function createAuthenticationModule() {
  const credentialRepository = createPasswordCredentialRepository();

  const sessionRepository = createSessionRepository();

  const sessionService = createSessionService(sessionRepository);

  const dummyPasswordHash = await hashPassword(dummyPassword);

  const authenticatePassword = createPasswordAuthenticator({
    dummyPasswordHash,
    verifyPassword,

    findCredentialByEmail: credentialRepository.findCredentialByEmail,

    recordFailedLogin: credentialRepository.recordFailedLogin,

    clearFailedLogins: credentialRepository.clearFailedLogins,

    now: () => new Date(),
  });

  return createAuthenticationRouter({
    authenticatePassword,
    issueSession: sessionService.issueSession,
    authenticateSession: sessionService.authenticateSession,
    revokeSession: sessionService.revokeSession,
    sessionCookie: createSessionCookieManager(),
  });
}
