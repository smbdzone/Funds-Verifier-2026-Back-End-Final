import jwt from 'jsonwebtoken'
import crypto from 'crypto'

/**
 * Short-lived proof that the backend itself verified a UAE PASS identity.
 *
 * Issued by POST /user/get-token only after the authorization code was
 * exchanged with UAE PASS and the userinfo endpoint returned the profile.
 * POST /user/store-user accepts the login only with this token and takes the
 * identity (email, names, phone, UAE PASS uuid, userType) from it, never from
 * the request body.
 *
 * Signed with a key derived from SECRET_KEY (or UAE_PASS_LOGIN_SECRET if set)
 * so it can never be confused with an access token.
 */

const AUDIENCE = 'fv-uaepass-store-user'
const ISSUER = 'fv-backend'
const EXPIRES_IN = '5m'

const getSigningKey = () => {
  if (process.env.UAE_PASS_LOGIN_SECRET?.trim()) {
    return process.env.UAE_PASS_LOGIN_SECRET.trim()
  }
  if (!process.env.SECRET_KEY) {
    throw new Error('SECRET_KEY is not configured')
  }
  return crypto
    .createHmac('sha256', process.env.SECRET_KEY)
    .update('uaepass-login-token-v1')
    .digest('hex')
}

export const issueUaePassLoginToken = (userInfo) =>
  jwt.sign(
    {
      email: userInfo.email,
      fullnameEN: userInfo.fullnameEN,
      lastnameEN: userInfo.lastnameEN,
      mobile: userInfo.mobile,
      uaePassUuid: userInfo.uuid,
      userType: userInfo.userType,
    },
    getSigningKey(),
    {
      algorithm: 'HS256',
      audience: AUDIENCE,
      issuer: ISSUER,
      expiresIn: EXPIRES_IN,
    },
  )

/** Returns the verified claims, or throws if the token is invalid/expired. */
export const verifyUaePassLoginToken = (token) =>
  jwt.verify(String(token), getSigningKey(), {
    algorithms: ['HS256'],
    audience: AUDIENCE,
    issuer: ISSUER,
  })
