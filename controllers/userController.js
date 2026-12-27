const crypto = require('crypto');
const db = require('../config/db');
const { INVITE_HOURS, hashToken, newToken, inviteInfo } = require('../utils/invites');

// Stored role values. Keep in step with the users.role rule in the database.
const ROLES = ['Admin', 'Project_Manager', 'Coordinator'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const parseId = (v) => (/^\d+$/.test(String(v)) && Number(v) > 0 && Number(v) < 2147483647 ? Number(v) : null);
const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

const audit = (client, userId, action, entityId, details) =>
  client.query(
    `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
     VALUES ($1, $2, 'user', $3, $4)`, [userId, action, entityId, JSON.stringify(details)]);

// Closes any unused link for this user, then creates a fresh one. Returns the plain token (shown once).
const issueInvite = async (client, userId) => {
  await client.query(
    `UPDATE user_invites SET invite_expires_at = NOW()
      WHERE invite_user_id = $1 AND invite_used_at IS NULL AND invite_expires_at > NOW()`, [userId]);
  const token = newToken();
  const r = await client.query(
    `INSERT INTO user_invites (invite_user_id, invite_token_hash, invite_expires_at)
     VALUES ($1, $2, NOW() + ($3 || ' hours')::interval) RETURNING invite_expires_at`,
    [userId, hashToken(token), String(INVITE_HOURS)]);
  return inviteInfo(token, r.rows[0].invite_expires_at);
};

const withTx = async (fn) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (res, e, label) => {
  if (e instanceof HttpError) return res.status(e.status).json({ success: false, message: e.message });
  console.error(label, e);
  res.status(500).json({ success: false, message: 'Internal server error' });
};

const USER_SELECT = `
  SELECT u.user_id, u.user_name, u.email, u.role, u.user_is_active, u.user_created_at,
         CASE WHEN NOT u.user_is_active THEN 'Inactive'
              WHEN u.password IS NOT NULL THEN 'Active'
              WHEN EXISTS (SELECT 1 FROM user_invites i WHERE i.invite_user_id = u.user_id
                              AND i.invite_used_at IS NULL AND i.invite_expires_at > NOW()) THEN 'Invited'
              ELSE 'Invite expired' END AS status
    FROM users u`;

// POST /api/users  { user_name, email, role }   Admin only.
// Registration: the Admin enters name, email and role; the user gets a one-time link (valid 48 hours)
// and sets their own password. No password is ever chosen or seen by the Admin.
const createUser = async (req, res) => {
  const name = typeof req.body?.user_name === 'string' ? req.body.user_name.replace(/\s+/g, ' ').trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = req.body?.role;
  const errors = [];
  if (!name || name.length > 100) errors.push('user_name is required (max 100 characters)');
  if (!EMAIL_RE.test(email) || email.length > 254) errors.push('email must be a valid email address');
  if (!ROLES.includes(role)) errors.push(`role must be one of: ${ROLES.join(', ')}`);
  if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });

  try {
    const out = await withTx(async (client) => {
      // existing emails may have been typed with capitals, so compare ignoring case
      const same = await client.query('SELECT 1 FROM users WHERE lower(email) = $1', [email]);
      if (same.rowCount) throw new HttpError(409, 'A user with this email already exists');
      let id;
      try {
        const ins = await client.query(
          `INSERT INTO users (user_name, email, role, password, user_created_by)
           VALUES ($1, $2, $3, NULL, $4) RETURNING user_id`, [name, email, role, req.user.user_id]);
        id = ins.rows[0].user_id;
      } catch (e) {
        if (e.code === '23505') throw new HttpError(409, 'A user with this email already exists');
        throw e;
      }
      const invite = await issueInvite(client, id);
      await audit(client, req.user.user_id, 'CREATE', id, { email, role });
      const u = await client.query(`${USER_SELECT} WHERE u.user_id = $1`, [id]);
      return { user: u.rows[0], invite };
    });
    noStore(res);
    res.status(201).json({ success: true, message: 'User created. Share the invite link with them so they can set a password', ...out });
  } catch (e) { fail(res, e, 'Create User Error:'); }
};

// GET /api/users?role=&status=&q=   Admin only
const listUsers = async (req, res) => {
  try {
    const params = [];
    let where = ' WHERE 1=1';
    const { role, q, status } = req.query;
    if (typeof role === 'string' && ROLES.includes(role)) { params.push(role); where += ` AND u.role = $${params.length}`; }
    if (typeof q === 'string' && q.trim()) {
      params.push(`%${q.trim().replace(/[\\%_]/g, '\\$&')}%`);
      where += ` AND (u.user_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`;
    }
    const r = await db.query(`SELECT * FROM (${USER_SELECT}${where}) x ORDER BY x.user_name LIMIT 500`, params);
    let users = r.rows;
    if (typeof status === 'string' && status) users = users.filter((u) => u.status.toLowerCase() === status.toLowerCase());
    res.json({ success: true, count: users.length, users });
  } catch (e) { fail(res, e, 'List Users Error:'); }
};

// POST /api/users/:id/invite   Admin only
// A new link for a user who has not registered yet (link expired or lost) or who forgot their password.
// An existing password keeps working until the user sets a new one through the link.
const inviteUser = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid user id' });
  try {
    const out = await withTx(async (client) => {
      const u = await client.query(`${USER_SELECT} WHERE u.user_id = $1 FOR UPDATE OF u`, [id]);
      if (!u.rows[0]) throw new HttpError(404, 'User not found');
      if (!u.rows[0].user_is_active) throw new HttpError(409, 'This user is inactive. Reactivate them first');
      const invite = await issueInvite(client, id);
      await audit(client, req.user.user_id, 'INVITE', id, { status_before: u.rows[0].status });
      return { user: u.rows[0], invite };
    });
    noStore(res);
    res.json({ success: true, message: 'New invite link created. Earlier links no longer work', ...out });
  } catch (e) { fail(res, e, 'Invite User Error:'); }
};

// PATCH /api/users/:id  { user_name?, role?, user_is_active? }   Admin only
// "Delete" a user = set user_is_active to false. Their history stays; they can no longer log in.
// The email cannot be changed here.
const updateUser = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid user id' });
  const b = req.body || {};
  const allowed = ['user_name', 'role', 'user_is_active'];
  const unknown = Object.keys(b).filter((k) => !allowed.includes(k));
  if (unknown.length) return res.status(400).json({ success: false, message: `Cannot change: ${unknown.join(', ')}` });

  const sets = [], params = [], errors = [];
  if (b.user_name !== undefined) {
    const n = typeof b.user_name === 'string' ? b.user_name.replace(/\s+/g, ' ').trim() : '';
    if (!n || n.length > 100) errors.push('user_name must be 1 to 100 characters');
    else { params.push(n); sets.push(`user_name = $${params.length}`); }
  }
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) errors.push(`role must be one of: ${ROLES.join(', ')}`);
    else { params.push(b.role); sets.push(`role = $${params.length}`); }
  }
  if (b.user_is_active !== undefined) {
    if (typeof b.user_is_active !== 'boolean') errors.push('user_is_active must be true or false');
    else { params.push(b.user_is_active); sets.push(`user_is_active = $${params.length}`); }
  }
  if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });
  if (!sets.length) return res.status(400).json({ success: false, message: 'Nothing to update' });
  if (id === req.user.user_id && (b.role !== undefined || b.user_is_active !== undefined)) {
    return res.status(400).json({ success: false, message: 'You cannot change your own role or deactivate yourself' });
  }

  try {
    const out = await withTx(async (client) => {
      const cur = await client.query('SELECT user_id, role, user_is_active FROM users WHERE user_id = $1 FOR UPDATE', [id]);
      if (!cur.rows[0]) throw new HttpError(404, 'User not found');
      if (b.role !== undefined && b.role !== cur.rows[0].role) {
        // Changing the role would leave their projects or tasks with the wrong kind of person
        const busy = await client.query(
          `SELECT (SELECT COUNT(*) FROM projects WHERE pro_managed_by = $1 AND pro_is_archived = false)::int AS managed,
                  (SELECT COUNT(*) FROM project_coordinators pc JOIN projects p ON p.pro_id = pc.coord_project_id
                    WHERE pc.coord_user_id = $1 AND p.pro_is_archived = false)::int AS assigned,
                  (SELECT COUNT(*) FROM tasks WHERE task_assigned_to = $1 AND COALESCE(task_status, 'Pending') <> 'Completed')::int AS open_tasks`,
          [id]);
        const x = busy.rows[0];
        if (x.managed || x.assigned || x.open_tasks) {
          throw new HttpError(409,
            `Cannot change the role yet: this user manages ${x.managed} project(s), is assigned to ${x.assigned} project(s) and has ${x.open_tasks} open task(s). Reassign them first`);
        }
      }
      params.push(id);
      await client.query(`UPDATE users SET ${sets.join(', ')}, user_updated_at = NOW() WHERE user_id = $${params.length}`, params);
      await audit(client, req.user.user_id, b.user_is_active === false ? 'DEACTIVATE' : 'UPDATE', id,
        { user_name: b.user_name, role: b.role, user_is_active: b.user_is_active });
      const u = await client.query(`${USER_SELECT} WHERE u.user_id = $1`, [id]);
      return u.rows[0];
    });
    res.json({ success: true, user: out });
  } catch (e) { fail(res, e, 'Update User Error:'); }
};

module.exports = { createUser, listUsers, inviteUser, updateUser, ROLES };
