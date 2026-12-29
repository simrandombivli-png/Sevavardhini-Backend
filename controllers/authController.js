const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { hashToken } = require('../utils/invites');
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // top of file



// LOGIN USER
// LOGIN USER
const login = async (req, res) => {
  try {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password' });
    }

    const { rows } = await db.query(
      `SELECT user_id, user_name, email, role, password, user_is_active,
              (to_jsonb(users) - 'password') AS profile
         FROM users WHERE lower(email) = $1`, [email]);
    const user = rows[0];

    // always run bcrypt, even for unknown emails, so response time doesn't reveal who exists
    const ok = await bcrypt.compare(password, user?.password || DUMMY_HASH);
    if (!user || !user.password || !user.user_is_active || !ok) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const token = jwt.sign({ user_id: user.user_id }, process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h', algorithm: 'HS256' });

    const profile = user.profile || {};
    res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        user_id: user.user_id,
        user_name: user.user_name,
        email: user.email,
        role: user.role,
        joined_date: profile.joined_date ? String(profile.joined_date).slice(0, 10) : (profile.user_created_at ? String(profile.user_created_at).slice(0, 10) : null),
        gender: profile.gender ?? null,
        employment_type: profile.employment_type ?? 'permanent',
        contract_working_days: profile.contract_working_days ?? 0
      }
    });
  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};



// GET CURRENT USER PROFILE
const getMe = async (req, res) => {
  try {
    const result = await db.query(
      `SELECT user_id, user_name, email, role, user_created_at,
              (to_jsonb(users) - 'password') AS profile
         FROM users WHERE user_id = $1`,
      [req.user.user_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const row = result.rows[0];
    const profile = row.profile || {};
    res.status(200).json({
      success: true,
      user: {
        user_id: row.user_id,
        user_name: row.user_name,
        email: row.email,
        role: row.role,
        user_created_at: row.user_created_at,
        joined_date: profile.joined_date ? String(profile.joined_date).slice(0, 10) : (profile.user_created_at ? String(profile.user_created_at).slice(0, 10) : null),
        gender: profile.gender ?? null,
        employment_type: profile.employment_type ?? 'permanent',
        contract_working_days: profile.contract_working_days ?? 0,
      }
    });
  } catch (error) {
    console.error('GetMe Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};
// CHANGE PASSWORD
const changePassword = async (req, res) => {
  try {
    const currentPassword = String(req.body?.current_password ?? '');
    const newPassword = String(req.body?.new_password ?? '');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Please provide current_password and new_password' });
    }
    if (newPassword.length < 8 || newPassword.length > 16) {
      return res.status(400).json({ success: false, message: 'New password must be 8 to 16 characters long' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ success: false, message: 'New password must be different from the current password' });
    }

    const { rows } = await db.query('SELECT password FROM users WHERE user_id = $1', [req.user.user_id]);
    const ok = await bcrypt.compare(currentPassword, rows[0]?.password || DUMMY_HASH);
    if (!rows[0] || !ok) {
      return res.status(400).json({ success: false, message: 'Current password is incorrect' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await db.query(
      'UPDATE users SET password = $1, user_updated_at = NOW() WHERE user_id = $2',
      [hashed, req.user.user_id]
    );

    res.status(200).json({ success: true, message: 'Password changed successfully' });
  } catch (error) {
    console.error('Change Password Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// ---- Registration: the user opens the link the Admin shared and sets their own password ----
const LINK_BAD = 'This link is invalid or has expired. Ask your Admin for a new one';
const tokenOf = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : null);

// GET /api/auth/invite/:token  (no login needed) -> lets the "set password" page greet the user
const getInvite = async (req, res) => {
  try {
    const t = tokenOf(req.params.token);
    const r = t && await db.query(
      `SELECT u.user_name, u.email, u.role, u.password IS NULL AS is_new_account, i.invite_expires_at
         FROM user_invites i JOIN users u ON u.user_id = i.invite_user_id
        WHERE i.invite_token_hash = $1 AND i.invite_used_at IS NULL
          AND i.invite_expires_at > NOW() AND u.user_is_active = true`, [hashToken(t)]);
    if (!r || !r.rows[0]) return res.status(404).json({ success: false, message: LINK_BAD });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, invite: { ...r.rows[0], expires_at: r.rows[0].invite_expires_at, invite_expires_at: undefined } });
  } catch (error) {
    console.error('Get Invite Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// POST /api/auth/set-password  { token, password }  (no login needed). The link works once.
const setPassword = async (req, res) => {
  const t = tokenOf(req.body?.token);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!t) return res.status(400).json({ success: false, message: LINK_BAD });
  if (password.length < 8 || password.length > 16) {
    return res.status(400).json({ success: false, message: 'Password must be 8 to 16 characters long' });
  }
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `SELECT i.invite_id, u.user_id, u.email
         FROM user_invites i JOIN users u ON u.user_id = i.invite_user_id
        WHERE i.invite_token_hash = $1 AND i.invite_used_at IS NULL
          AND i.invite_expires_at > NOW() AND u.user_is_active = true
        FOR UPDATE OF i`, [hashToken(t)]);
    if (!r.rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({ success: false, message: LINK_BAD }); }
    const { invite_id, user_id } = r.rows[0];
    const hashed = await bcrypt.hash(password, 10);
    await client.query('UPDATE users SET password = $1, user_updated_at = NOW() WHERE user_id = $2', [hashed, user_id]);
    await client.query('UPDATE user_invites SET invite_used_at = NOW() WHERE invite_id = $1', [invite_id]);
    await client.query(  // any other unused link for this user stops working too
      `UPDATE user_invites SET invite_expires_at = NOW()
        WHERE invite_user_id = $1 AND invite_used_at IS NULL AND invite_expires_at > NOW()`, [user_id]);
    await client.query(
      `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
       VALUES ($1, 'SET_PASSWORD', 'user', $1, '{}')`, [user_id]);
    await client.query('COMMIT');
    res.json({ success: true, message: 'Password set. You can now log in' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Set Password Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  } finally {
    client.release();
  }
};

module.exports = { login, getMe, changePassword, getInvite, setPassword };
