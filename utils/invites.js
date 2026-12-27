const crypto = require('crypto');

const INVITE_HOURS = 48;   // how long a registration / password link works

// Only a hash of the token is stored, so a copy of the database cannot be used to take over an account.
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');

// APP_URL (optional) is the address of the website, e.g. https://sevavardhini.vercel.app.
// With it, the Admin gets a ready-to-send link. Without it, the frontend builds the link from invite_path.
const inviteInfo = (token, expiresAt) => {
  const base = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const path = `/set-password?token=${token}`;
  return {
    invite_token: token,
    invite_path: path,
    invite_link: base ? base + path : null,
    expires_at: expiresAt,
    valid_for_hours: INVITE_HOURS,
  };
};

module.exports = { INVITE_HOURS, hashToken, newToken, inviteInfo };
