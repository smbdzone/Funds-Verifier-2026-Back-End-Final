import { verifyUaePassLoginToken } from '../utils/uaePassLoginToken.js'

/**
 * Guards POST /user/store-user. The caller must present the uaePassToken that
 * POST /user/get-token returned after verifying the user with UAE PASS.
 *
 * The verified identity overwrites whatever the browser sent, so the email,
 * name, phone, UAE PASS uuid and userType can no longer be chosen by the client.
 * Runs before validateEmail and the rate limiters so they key on the verified
 * email.
 */
export const requireUaePassLoginToken = (req, res, next) => {
  const token = req.body?.uaePassToken
  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'UAE PASS verification is required. Please sign in again.',
    })
  }

  let claims
  try {
    claims = verifyUaePassLoginToken(token)
  } catch {
    return res.status(401).json({
      success: false,
      message: 'UAE PASS session is invalid or expired. Please sign in again.',
    })
  }

  if (!claims?.email) {
    return res.status(400).json({
      success: false,
      message: 'Your UAE PASS account has no email address.',
    })
  }

  // SOP1 (unverified) UAE PASS accounts are not eligible. Previously this was
  // checked only in the browser.
  if (claims.userType === 'SOP1') {
    return res.status(403).json({
      success: false,
      message: 'You are not eligible to access this service.',
    })
  }

  req.uaePassIdentity = claims
  req.body.email = claims.email
  req.body.name = claims.fullnameEN
  req.body.lastname = claims.lastnameEN
  req.body.phone = claims.mobile
  req.body.uuid = claims.uaePassUuid
  req.body.userType = claims.userType
  delete req.body.uaePassToken

  return next()
}
