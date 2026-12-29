const db = require('../config/db');
const {
  calculateEmployeeBalances,
  validateLeaveApplication,
  computeEffectiveDays,
} = require('../utils/leavePolicy');

const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

const isoDate = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !isNaN(Date.parse(v)) &&
  new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

const LEAVE_SELECT = `
  SELECT l.leave_id, l.user_id, u.user_name, u.email, u.role AS user_role,
         l.leave_type, l.from_date::text AS from_date, l.to_date::text AS to_date,
         l.duration::float AS duration, l.is_half_day, l.half_day_session,
         l.is_pre_sanctioned, l.has_medical_cert, l.child_birth_date::text AS child_birth_date,
         l.reason, l.status, l.reviewed_by, rev.user_name AS reviewed_by_name,
         l.reviewed_at, l.created_at
    FROM leave_requests l
    JOIN users u ON u.user_id = l.user_id
    LEFT JOIN users rev ON rev.user_id = l.reviewed_by`;

async function getUserProfile(userId) {
  const { rows } = await db.query(
    `SELECT user_id, user_name, email, role, user_created_at,
            (to_jsonb(users) - 'password') AS profile
       FROM users WHERE user_id = $1`,
    [userId]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  const p = r.profile || {};
  return {
    user_id: r.user_id,
    user_name: r.user_name,
    email: r.email,
    role: r.role,
    user_created_at: r.user_created_at,
    joined_date: p.joined_date
      ? String(p.joined_date).slice(0, 10)
      : r.user_created_at
        ? String(r.user_created_at).slice(0, 10)
        : null,
    gender: p.gender ?? null,
    employment_type: p.employment_type ?? 'permanent',
    contract_working_days: p.contract_working_days ?? 0,
  };
}

// GET /api/leaves
// Admin & Project_Manager see all requests; Coordinator sees only their own.
const listLeaves = async (req, res) => {
  try {
    const canApprove = ['Admin', 'Project_Manager'].includes(req.user.role);
    const params = [];
    const conditions = [];

    if (!canApprove) {
      params.push(req.user.user_id);
      conditions.push(`l.user_id = $${params.length}`);
    }
    if (req.query.status && ['Pending', 'Approved', 'Rejected'].includes(req.query.status)) {
      params.push(req.query.status);
      conditions.push(`l.status = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await db.query(
      `${LEAVE_SELECT} ${where} ORDER BY l.from_date DESC, l.leave_id DESC`,
      params
    );

    res.json({ success: true, leaves: rows });
  } catch (error) {
    console.error('List Leaves Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// GET /api/leaves/balances
const getBalances = async (req, res) => {
  try {
    const profile = await getUserProfile(req.user.user_id);
    if (!profile) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const { rows: userLeaves } = await db.query(
      `SELECT leave_id, user_id, leave_type, from_date::text AS from_date,
              to_date::text AS to_date, duration::float AS duration,
              is_half_day, is_pre_sanctioned, status
         FROM leave_requests
        WHERE user_id = $1`,
      [req.user.user_id]
    );
    const balances = calculateEmployeeBalances(profile, userLeaves);
    res.json({ success: true, balances });
  } catch (error) {
    console.error('Get Leave Balances Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// POST /api/leaves
const applyLeave = async (req, res) => {
  try {
    const b = req.body || {};
    if (b.from_date && !isoDate(b.from_date)) {
      return res.status(400).json({ success: false, message: 'from_date must be YYYY-MM-DD' });
    }
    if (b.to_date && !isoDate(b.to_date)) {
      return res.status(400).json({ success: false, message: 'to_date must be YYYY-MM-DD' });
    }
    if (b.child_birth_date && !isoDate(b.child_birth_date)) {
      return res.status(400).json({ success: false, message: 'child_birth_date must be YYYY-MM-DD' });
    }
    if (b.is_half_day && b.half_day_session && !['First Half', 'Second Half'].includes(b.half_day_session)) {
      return res.status(400).json({ success: false, message: 'half_day_session must be First Half or Second Half' });
    }

    const profile = await getUserProfile(req.user.user_id);
    if (!profile) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const { rows: existingLeaves } = await db.query(
      `SELECT leave_id, user_id, leave_type, from_date::text AS from_date,
              to_date::text AS to_date, duration::float AS duration,
              is_half_day, is_pre_sanctioned, status
         FROM leave_requests
        WHERE user_id = $1`,
      [req.user.user_id]
    );

    const balances = calculateEmployeeBalances(profile, existingLeaves);
    const validationError = validateLeaveApplication(b, profile, balances, existingLeaves);
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const isHalfDay = Boolean(b.is_half_day);
    const isPreSanctioned = b.is_pre_sanctioned !== false;
    const hasMedicalCert = Boolean(b.has_medical_cert);
    const halfDaySession = isHalfDay ? b.half_day_session || 'First Half' : null;
    const childBirthDate = b.child_birth_date || null;
    const reason = String(b.reason).trim();
    const duration = computeEffectiveDays({
      leave_type: b.leave_type,
      from_date: b.from_date,
      to_date: b.to_date,
      is_half_day: isHalfDay,
      is_pre_sanctioned: isPreSanctioned,
    });

    const { rows: inserted } = await db.query(
      `INSERT INTO leave_requests
         (user_id, leave_type, from_date, to_date, duration, is_half_day, half_day_session,
          is_pre_sanctioned, has_medical_cert, child_birth_date, reason, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Pending')
       RETURNING leave_id`,
      [
        req.user.user_id,
        b.leave_type,
        b.from_date,
        b.to_date,
        duration,
        isHalfDay,
        halfDaySession,
        isPreSanctioned,
        hasMedicalCert,
        childBirthDate,
        reason,
      ]
    );

    const leaveId = inserted[0].leave_id;
    await db.query(
      `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
       VALUES ($1, 'apply_leave', 'leave_request', $2, $3)`,
      [
        req.user.user_id,
        leaveId,
        JSON.stringify({ leave_type: b.leave_type, from_date: b.from_date, to_date: b.to_date, duration }),
      ]
    );

    const { rows: fullRows } = await db.query(`${LEAVE_SELECT} WHERE l.leave_id = $1`, [leaveId]);
    res.status(201).json({ success: true, leave: fullRows[0] });
  } catch (error) {
    console.error('Apply Leave Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// PATCH /api/leaves/:id/status (Admin & Project_Manager)
const reviewLeave = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ success: false, message: 'Invalid leave id' });
    }
    const status = req.body?.status;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: 'status must be Approved or Rejected' });
    }

    const { rows: existing } = await db.query(
      `SELECT leave_id, user_id, status, from_date::text AS from_date, to_date::text AS to_date
         FROM leave_requests WHERE leave_id = $1`,
      [id]
    );
    if (!existing[0]) {
      return res.status(404).json({ success: false, message: 'Leave request not found' });
    }
    if (existing[0].status !== 'Pending') {
      return res.status(400).json({ success: false, message: 'Only Pending leave requests can be reviewed' });
    }

    if (status === 'Approved') {
      const { rows: conflicts } = await db.query(
        `SELECT leave_id, leave_type, from_date::text AS from_date, to_date::text AS to_date
           FROM leave_requests
          WHERE user_id = $1
            AND leave_id <> $2
            AND status = 'Approved'
            AND from_date <= $4::date
            AND to_date >= $3::date
          LIMIT 1`,
        [existing[0].user_id, id, existing[0].from_date, existing[0].to_date]
      );
      if (conflicts[0]) {
        return res.status(409).json({
          success: false,
          message: `Cannot approve: overlaps with an already approved ${conflicts[0].leave_type} (${conflicts[0].from_date} to ${conflicts[0].to_date}).`,
        });
      }
    }

    await db.query(
      `UPDATE leave_requests
          SET status = $1, reviewed_by = $2, reviewed_at = NOW(), updated_at = NOW()
        WHERE leave_id = $3`,
      [status, req.user.user_id, id]
    );

    await db.query(
      `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
       VALUES ($1, $2, 'leave_request', $3, $4)`,
      [req.user.user_id, `leave_${status.toLowerCase()}`, id, JSON.stringify({ status })]
    );

    const { rows: fullRows } = await db.query(`${LEAVE_SELECT} WHERE l.leave_id = $1`, [id]);
    res.json({ success: true, leave: fullRows[0] });
  } catch (error) {
    console.error('Review Leave Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// DELETE /api/leaves/:id (Owner can withdraw a Pending request)
const cancelLeave = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ success: false, message: 'Invalid leave id' });
    }

    const { rows: existing } = await db.query(
      'SELECT leave_id, user_id, status FROM leave_requests WHERE leave_id = $1',
      [id]
    );
    if (!existing[0]) {
      return res.status(404).json({ success: false, message: 'Leave request not found' });
    }
    if (existing[0].user_id !== req.user.user_id && req.user.role !== 'Admin') {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }
    if (existing[0].status !== 'Pending') {
      return res.status(400).json({ success: false, message: 'Only Pending leave requests can be cancelled' });
    }

    await db.query('DELETE FROM leave_requests WHERE leave_id = $1', [id]);
    res.json({ success: true, message: 'Leave request cancelled' });
  } catch (error) {
    console.error('Cancel Leave Error:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

module.exports = {
  listLeaves,
  getBalances,
  applyLeave,
  reviewLeave,
  cancelLeave,
};
