import { AppError } from "../errors/AppError.js";
import { isAccessDenied } from "../../infrastructure/accessTokenDenylist.service.js";
import { verifyAccessToken } from "../../infrastructure/token.service.js";
import { userRepository } from "../../modules/user/user.repository.js";
import { isSuspended, tokenRevoked } from "../../modules/user/user.status.js";
import { enterDemoIfReview } from "../demoMode.js";

export async function authMiddleware(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) throw new AppError(401, "Authentication required");
    // Several routers guard the same path: check the token once per request.
    if (req.auth && req.auth.token === token) return next();

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(401, "Invalid or expired token");
    }

    if (await isAccessDenied(payload.jti)) {
      throw new AppError(401, "Invalid or expired token");
    }

    const user = await userRepository.findForAuth(payload.userId);
    // A suspended account is told why (403), instead of being silently signed out.
    if (user && user.isActive && isSuspended(user)) {
      throw new AppError(403, "Your account is suspended. Please contact support.", [{ field: "account", message: "ACCOUNT_SUSPENDED" }]);
    }
    if (!user || !user.isActive || !user.isNumberVerified || tokenRevoked(user, payload.iat)) {
      throw new AppError(401, "Invalid or expired token");
    }

    req.auth = {
      userId: String(user._id),
      role: user.role?.slug,
      permissions: (user.role?.permissions || []).map((permission) => permission.key),
      jti: payload.jti,
      exp: payload.exp,
      token,
      user,
    };
    // The store review account runs in demo mode (see common/demoMode.js).
    enterDemoIfReview(user);
    next();
  } catch (err) {
    next(err);
  }
}

// A guest request: no identity, so personalized data is skipped and public data is returned.
const GUEST_AUTH = { userId: null, role: null, permissions: [], user: null, guest: true };

/**
 * Like authMiddleware, but a missing, invalid, expired, denied, revoked or
 * suspended token never fails the request: req.auth is set to a guest instead,
 * so public browsing endpoints answer 200 with generic data. A fully valid
 * token still yields the same req.auth as authMiddleware (personalized data).
 */
export async function optionalAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) {
      req.auth = { ...GUEST_AUTH };
      return next();
    }
    // Another router already authenticated this exact token this request.
    if (req.auth && req.auth.token === token) return next();

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      req.auth = { ...GUEST_AUTH };
      return next();
    }

    if (await isAccessDenied(payload.jti)) {
      req.auth = { ...GUEST_AUTH };
      return next();
    }

    const user = await userRepository.findForAuth(payload.userId);
    if (!user || !user.isActive || !user.isNumberVerified || isSuspended(user) || tokenRevoked(user, payload.iat)) {
      req.auth = { ...GUEST_AUTH };
      return next();
    }

    req.auth = {
      userId: String(user._id),
      role: user.role?.slug,
      permissions: (user.role?.permissions || []).map((permission) => permission.key),
      jti: payload.jti,
      exp: payload.exp,
      token,
      user,
    };
    // The store review account runs in demo mode (see common/demoMode.js).
    enterDemoIfReview(user);
    next();
  } catch (err) {
    next(err);
  }
}
