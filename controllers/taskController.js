const db = require('../config/db');

// Keep these lists in sync with the CHECK constraints on the tasks table.
const STATUSES = ['Pending', 'In_Progress', 'Completed'];
const PRIORITIES = ['Low', 'Medium', 'High'];

// ---------- validation ----------
const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

const isoDate = (v) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !isNaN(Date.parse(v)) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

// Checks the fields of a task. partial = true for PATCH (only checks what was sent).
const parseTask = (b = {}, partial) => {
  const errors = [];
  const data = {};
  const has = (k) => b[k] !== undefined;

  if (has('project_id') && partial) errors.push('A task cannot be moved to another project');

  if (!partial || has('task_title')) {
    const v = typeof b.task_title === 'string' ? b.task_title.trim() : '';
    if (!v || v.length > 200) errors.push('task_title is required (max 200 characters)');
    data.task_title = v;
  }
  if (has('task_description')) {
    if (b.task_description !== null && typeof b.task_description !== 'string') {
      errors.push('task_description must be text');
    } else {
      data.task_description = b.task_description === null ? null : b.task_description.trim();
    }
  }
  if (has('task_assigned_to')) {
    if (b.task_assigned_to === null) data.task_assigned_to = null;
    else {
      const n = parseId(b.task_assigned_to);
      if (!n) errors.push('task_assigned_to must be a user id or null');
      else data.task_assigned_to = n;
    }
  }
  if (has('task_status')) {
    if (!STATUSES.includes(b.task_status)) errors.push(`task_status must be one of: ${STATUSES.join(', ')}`);
    data.task_status = b.task_status;
  }
  if (has('task_priority')) {
    if (!PRIORITIES.includes(b.task_priority)) errors.push(`task_priority must be one of: ${PRIORITIES.join(', ')}`);
    data.task_priority = b.task_priority;
  }
  if (has('deadline')) {
    if (b.deadline !== null && !isoDate(b.deadline)) errors.push('deadline must be a valid date in YYYY-MM-DD format');
    data.deadline = b.deadline;
  }
  return { errors, data };
};

// ---------- helpers ----------
// "Today" in Indian time, so a task is overdue only after its deadline day has fully passed
const TODAY = `(NOW() AT TIME ZONE 'Asia/Kolkata')::date`;
const OVERDUE = `(t.deadline IS NOT NULL AND t.deadline < ${TODAY} AND COALESCE(t.task_status, 'Pending') <> 'Completed')`;
// A remark written on or after the deadline day counts as the explanation for the delay
const HAS_LATE_REMARK = `EXISTS (SELECT 1 FROM task_remarks r0
                                  WHERE r0.remark_task_id = t.task_id
                                    AND r0.remark_created_at >= (t.deadline::timestamp AT TIME ZONE 'Asia/Kolkata'))`;

const TASK_SELECT = `
  SELECT t.task_id, t.project_id, p.pro_title, t.task_title, t.task_description,
         t.task_assigned_to, u.user_name AS assigned_to_name,
         t.task_status, t.task_priority, t.deadline::text AS deadline,
         t.task_created_at, t.task_updated_at,
         ${OVERDUE} AS is_overdue,
         (${OVERDUE} AND NOT ${HAS_LATE_REMARK}) AS remark_required,
         EXISTS (SELECT 1 FROM task_photos ph WHERE ph.photo_task_id = t.task_id) AS has_photo,
         EXISTS (SELECT 1 FROM task_photos ph WHERE ph.photo_task_id = t.task_id AND ph.latitude IS NOT NULL) AS photo_has_gps,
         (SELECT COUNT(*)::int FROM task_remarks r1 WHERE r1.remark_task_id = t.task_id) AS remark_count,
         (SELECT r2.remark_text FROM task_remarks r2 WHERE r2.remark_task_id = t.task_id
           ORDER BY r2.remark_created_at DESC, r2.remark_id DESC LIMIT 1) AS latest_remark,
         (SELECT r3.remark_reason FROM task_remarks r3 WHERE r3.remark_task_id = t.task_id AND r3.remark_reason IS NOT NULL
           ORDER BY r3.remark_created_at DESC, r3.remark_id DESC LIMIT 1) AS latest_reason
    FROM tasks t
    JOIN projects p ON p.pro_id = t.project_id
    LEFT JOIN users u ON u.user_id = t.task_assigned_to`;


// Admin: everything. Project Manager: tasks of their own, non-archived projects.
// Coordinator: only tasks assigned to them, in non-archived projects.
const visibility = (user, startAt) => {
  if (user.role === 'Admin') return { sql: 'TRUE', params: [] };
  if (user.role === 'Project_Manager') {
    return { sql: `p.pro_managed_by = $${startAt} AND p.pro_is_archived = false`, params: [user.user_id] };
  }
  return { sql: `t.task_assigned_to = $${startAt} AND p.pro_is_archived = false`, params: [user.user_id] };
};

const audit = (client, userId, action, taskId, details) =>
  client.query(
    `INSERT INTO audit_logs (log_user_id, log_action, log_entity_type, log_entity_id, log_details)
     VALUES ($1, $2, 'task', $3, $4)`,
    [userId, action, taskId, JSON.stringify(details || {})]
  );

const withTransaction = async (fn) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally {
    client.release();
  }
};

// Used to stop a handler part-way: throw it, the catch block sends the response.
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const handleError = (res, error, label) => {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  if (error.code === '23514') {
    return res.status(400).json({ success: false, message: 'One of the values is not allowed' });
  }
  if (error.code === '23503') {
    return res.status(400).json({ success: false, message: 'A referenced project or user does not exist' });
  }
  if (error.code === '22P02') {
    return res.status(400).json({ success: false, message: 'Invalid value' });
  }
  console.error(label, error);
  return res.status(500).json({ success: false, message: 'Internal server error' });
};

// The assignee must be an active Coordinator that is assigned to this project.
const checkAssignee = async (client, projectId, userId) => {
  const { rows } = await client.query(
    `SELECT 1
       FROM users u
       JOIN project_coordinators pc ON pc.coord_user_id = u.user_id AND pc.coord_project_id = $1
      WHERE u.user_id = $2 AND u.role = 'Coordinator' AND u.user_is_active = true`,
    [projectId, userId]
  );
  if (!rows[0]) throw new HttpError(400, 'task_assigned_to must be an active coordinator of this project');
};

// Loads a task + its project and locks the task row. Throws 404 if the user may not see it.
const loadForChange = async (client, taskId, user) => {
  const { rows } = await client.query(
    `SELECT t.task_id, t.project_id, t.task_assigned_to, t.task_status,
            p.pro_managed_by, p.pro_is_archived,
            (t.deadline IS NOT NULL AND t.deadline < ${TODAY}) AS deadline_passed,
            ${HAS_LATE_REMARK} AS has_late_remark
       FROM tasks t JOIN projects p ON p.pro_id = t.project_id
      WHERE t.task_id = $1
        FOR UPDATE OF t`,
    [taskId]
  );
  const task = rows[0];
  if (!task) throw new HttpError(404, 'Task not found');
  if (user.role === 'Project_Manager' && task.pro_managed_by !== user.user_id) {
    throw new HttpError(404, 'Task not found');
  }
  if (user.role === 'Coordinator' && task.task_assigned_to !== user.user_id) {
    throw new HttpError(404, 'Task not found');
  }
  if (task.pro_is_archived) throw new HttpError(409, 'This project is archived. Restore it before changing its tasks');
  return task;
};

// Builds "col = $n" pairs for a dynamic UPDATE.
const buildSet = (data, startAt = 1) => {
  const cols = Object.keys(data);
  return {
    sql: cols.map((c, i) => `${c} = $${startAt + i}`).join(', '),
    params: cols.map((c) => data[c]),
    next: startAt + cols.length,
  };
};

const fetchOne = async (client, taskId) => {
  const { rows } = await client.query(`${TASK_SELECT} WHERE t.task_id = $1`, [taskId]);
  return rows[0];
};

// ---------- handlers ----------

// GET /api/tasks?project_id=&status=&priority=&assigned_to=&q=
const listTasks = async (req, res) => {
  try {
    const vis = visibility(req.user, 1);
    const where = [vis.sql];
    const params = [...vis.params];
    const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };

    if (req.query.project_id !== undefined) {
      const id = parseId(req.query.project_id);
      if (!id) return res.status(400).json({ success: false, message: 'project_id must be a number' });
      add('t.project_id = ?', id);
    }
    if (req.query.status !== undefined) {
      if (!STATUSES.includes(req.query.status)) {
        return res.status(400).json({ success: false, message: `status must be one of: ${STATUSES.join(', ')}` });
      }
      add('t.task_status = ?', req.query.status);
    }
    if (req.query.priority !== undefined) {
      if (!PRIORITIES.includes(req.query.priority)) {
        return res.status(400).json({ success: false, message: `priority must be one of: ${PRIORITIES.join(', ')}` });
      }
      add('t.task_priority = ?', req.query.priority);
    }
    if (req.query.assigned_to !== undefined) {
      const id = parseId(req.query.assigned_to);
      if (!id) return res.status(400).json({ success: false, message: 'assigned_to must be a number' });
      add('t.task_assigned_to = ?', id);
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const escaped = req.query.q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&');
      add('t.task_title ILIKE ?', `%${escaped}%`);
    }

    const { rows } = await db.query(
      `${TASK_SELECT} WHERE ${where.join(' AND ')}
        ORDER BY t.deadline ASC NULLS LAST, t.task_id DESC LIMIT 500`,
      params
    );
    res.status(200).json({ success: true, count: rows.length, tasks: rows });
  } catch (error) {
    handleError(res, error, 'List Tasks Error:');
  }
};

// GET /api/tasks/:id
const getTask = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const vis = visibility(req.user, 2);
    const { rows } = await db.query(`${TASK_SELECT} WHERE t.task_id = $1 AND ${vis.sql}`, [id, ...vis.params]);
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Task not found' });
    res.status(200).json({ success: true, task: rows[0] });
  } catch (error) {
    handleError(res, error, 'Get Task Error:');
  }
};

// POST /api/tasks   (Admin, Project_Manager of that project)
const createTask = async (req, res) => {
  try {
    const projectId = parseId(req.body?.project_id);
    if (!projectId) return res.status(400).json({ success: false, message: 'project_id is required' });
    const { errors, data } = parseTask(req.body, false);
    if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });

    const task = await withTransaction(async (client) => {
      const proj = await client.query(
        'SELECT pro_managed_by, pro_is_archived FROM projects WHERE pro_id = $1', [projectId]);
      const p = proj.rows[0];
      if (!p || (req.user.role === 'Project_Manager' && p.pro_managed_by !== req.user.user_id)) {
        throw new HttpError(404, 'Project not found');
      }
      if (p.pro_is_archived) throw new HttpError(409, 'This project is archived. Restore it before adding tasks');
      if (data.task_assigned_to) await checkAssignee(client, projectId, data.task_assigned_to);

      const row = { project_id: projectId, ...data };
      const cols = Object.keys(row);
      const ins = await client.query(
        `INSERT INTO tasks (${cols.join(', ')})
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING task_id`,
        cols.map((c) => row[c])
      );
      const taskId = ins.rows[0].task_id;
      await audit(client, req.user.user_id, 'CREATE', taskId, { project_id: projectId, task_title: data.task_title });
      return fetchOne(client, taskId);
    });

    res.status(201).json({ success: true, message: 'Task created', task });
  } catch (error) {
    handleError(res, error, 'Create Task Error:');
  }
};

// PATCH /api/tasks/:id   (Admin, Project_Manager of that project)
const updateTask = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const { errors, data } = parseTask(req.body, true);
    if (errors.length) return res.status(400).json({ success: false, message: 'Validation failed', errors });
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ success: false, message: 'Nothing to update' });
    }

    const task = await withTransaction(async (client) => {
      const current = await loadForChange(client, id, req.user);
      if (data.task_assigned_to) await checkAssignee(client, current.project_id, data.task_assigned_to);

      const set = buildSet({ ...data, task_updated_at: new Date() });
      await client.query(`UPDATE tasks SET ${set.sql} WHERE task_id = $${set.next}`, [...set.params, id]);
      await audit(client, req.user.user_id, 'UPDATE', id, { changed: Object.keys(data) });
      return fetchOne(client, id);
    });

    res.status(200).json({ success: true, message: 'Task updated', task });
  } catch (error) {
    handleError(res, error, 'Update Task Error:');
  }
};

// Reads { remark_reason, remark | remark_text } from a request body.
//  - remark_reason: one of the delay reasons (dropdown), optional unless the task is overdue
//  - remark text: optional (max 500). "Other" needs text. With a reason and no text, the reason is the text.
const readRemarkInput = (body = {}) => {
  const rawText = body.remark_text ?? body.remark;
  let text = null;
  if (rawText !== undefined && rawText !== null && !(typeof rawText === 'string' && rawText.trim() === '')) {
    text = parseRemark(rawText);
    if (!text) return { error: 'remark must be 1 to 500 characters' };
  }
  let reason = null;
  if (body.remark_reason !== undefined && body.remark_reason !== null && body.remark_reason !== '') {
    if (typeof body.remark_reason !== 'string') return { error: 'remark_reason must be one of the delay reasons' };
    reason = body.remark_reason.replace(/\s+/g, ' ').trim();
  }
  return { text, reason };
};

// Matches the chosen reason to the delay_reasons list (ignoring capitals). 400 if it is not on the list.
const matchReason = async (client, name) => {
  const { rows } = await client.query(
    `SELECT reason_name FROM delay_reasons WHERE lower(reason_name) = lower($1) AND reason_is_active = true`, [name]);
  if (!rows[0]) throw new HttpError(400, 'remark_reason must be one of the delay reasons (see GET /api/lookups)');
  return rows[0].reason_name;
};

// Saves a remark. Returns its id.
const saveRemark = async (client, taskId, userId, text, reason) => {
  const r = await client.query(
    `INSERT INTO task_remarks (remark_task_id, remark_user_id, remark_text, remark_reason)
     VALUES ($1, $2, $3, $4) RETURNING remark_id`, [taskId, userId, text || reason, reason]);
  return r.rows[0].remark_id;
};

// PATCH /api/tasks/:id/status   (Admin, Project_Manager of that project, Coordinator it is assigned to)
const updateStatus = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const status = req.body?.task_status;
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `task_status must be one of: ${STATUSES.join(', ')}` });
    }

    // Optional remark (reason + text) sent together with the status change
    const input = readRemarkInput(req.body);
    if (input.error) return res.status(400).json({ success: false, message: input.error });

    const task = await withTransaction(async (client) => {
      const current = await loadForChange(client, id, req.user);

      // NGO rule: a coordinator must give a reason (dropdown) for an overdue task that is not completed
      if (req.user.role === 'Coordinator' && current.deadline_passed && status !== 'Completed'
          && !current.has_late_remark && !input.reason) {
        throw new HttpError(400, 'This task is past its deadline. Select a reason (remark_reason) for the delay');
      }
      const reason = input.reason ? await matchReason(client, input.reason) : null;
      if (reason === 'Other' && !input.text) throw new HttpError(400, 'Please describe the reason in the remark when you choose "Other"');

      await client.query(
        'UPDATE tasks SET task_status = $1, task_updated_at = NOW() WHERE task_id = $2', [status, id]);
      if (input.text || reason) {
        const remarkId = await saveRemark(client, id, req.user.user_id, input.text, reason);
        await audit(client, req.user.user_id, 'REMARK', id, { remark_id: remarkId, reason });
      }
      await audit(client, req.user.user_id, 'STATUS', id, { from: current.task_status, to: status });
      return fetchOne(client, id);
    });

    res.status(200).json({ success: true, message: 'Status updated', task });
  } catch (error) {
    handleError(res, error, 'Update Status Error:');
  }
};

// ---------- remarks ----------
const parseRemark = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= 500 ? t : null;
};

// GET /api/tasks/:id/remarks   (anyone who can see the task)
const listRemarks = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const vis = visibility(req.user, 2);
    const seen = await db.query(
      `SELECT 1 FROM tasks t JOIN projects p ON p.pro_id = t.project_id WHERE t.task_id = $1 AND ${vis.sql}`,
      [id, ...vis.params]);
    if (!seen.rows[0]) return res.status(404).json({ success: false, message: 'Task not found' });

    const { rows } = await db.query(
      `SELECT r.remark_id, r.remark_text, r.remark_reason, r.remark_created_at, r.remark_user_id, u.user_name AS remark_by, r.remark_id AS id, r.remark_text AS remark, r.remark_created_at AS created_at, r.remark_user_id AS user_id, r.remark_task_id AS task_id
         FROM task_remarks r JOIN users u ON u.user_id = r.remark_user_id
        WHERE r.remark_task_id = $1
        ORDER BY r.remark_created_at DESC, r.remark_id DESC`, [id]);
    res.status(200).json({ success: true, count: rows.length, remarks: rows });
  } catch (error) {
    handleError(res, error, 'List Remarks Error:');
  }
};

// POST /api/tasks/:id/remarks   (the Coordinator the task is assigned to)
const addRemark = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const input = readRemarkInput(req.body);
    if (input.error) return res.status(400).json({ success: false, message: input.error });
    if (!input.text && !input.reason) {
      return res.status(400).json({ success: false, message: 'Select a reason (remark_reason) or write a remark (remark_text, 1 to 500 characters)' });
    }

    const out = await withTransaction(async (client) => {
      const current = await loadForChange(client, id, req.user);   // 404 unless the task is theirs; 409 if project archived
      // On an overdue task that is not completed, the reason (dropdown) is required
      if (current.deadline_passed && current.task_status !== 'Completed' && !input.reason) {
        throw new HttpError(400, 'This task is past its deadline. Select a reason (remark_reason) for the delay');
      }
      const reason = input.reason ? await matchReason(client, input.reason) : null;
      if (reason === 'Other' && !input.text) throw new HttpError(400, 'Please describe the reason in the remark when you choose "Other"');
      const remarkId = await saveRemark(client, id, req.user.user_id, input.text, reason);
      const ins = await client.query(
        `SELECT remark_id AS id, remark_text AS remark, remark_reason, remark_created_at AS created_at, remark_user_id AS user_id, remark_task_id AS task_id
           FROM task_remarks WHERE remark_id = $1`, [remarkId]);
      await audit(client, req.user.user_id, 'REMARK', id, { remark_id: remarkId, reason });
      return { remark: ins.rows[0], task: await fetchOne(client, id) };
    });

    res.status(201).json({ success: true, message: 'Remark added', remark: out.remark, task: out.task });
  } catch (error) {
    handleError(res, error, 'Add Remark Error:');
  }
};

// DELETE /api/tasks/:id   (Admin, Project_Manager of that project)
// Tasks have no archive column, so this removes the row. The audit log keeps a record of it.
const deleteTask = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });

    await withTransaction(async (client) => {
      await loadForChange(client, id, req.user);
      const before = await fetchOne(client, id);
      await client.query('DELETE FROM tasks WHERE task_id = $1', [id]);
      await audit(client, req.user.user_id, 'DELETE', id, {
        project_id: before.project_id, task_title: before.task_title, task_status: before.task_status,
      });
    });

    res.status(200).json({ success: true, message: 'Task deleted' });
  } catch (error) {
    handleError(res, error, 'Delete Task Error:');
  }
};

// GET /api/tasks/project/:projectId/coordinators  -> coordinators you can assign (for the dropdown)
const listAssignees = async (req, res) => {
  try {
    const projectId = parseId(req.params.projectId);
    if (!projectId) return res.status(400).json({ success: false, message: 'Invalid project id' });
    const { rows } = await db.query(
      `SELECT u.user_id, u.user_name
         FROM project_coordinators pc
         JOIN users u ON u.user_id = pc.coord_user_id AND u.user_is_active = true AND u.role = 'Coordinator'
         JOIN projects p ON p.pro_id = pc.coord_project_id
        WHERE pc.coord_project_id = $1
          AND ($2 = 'Admin' OR p.pro_managed_by = $3)
        ORDER BY u.user_name`,
      [projectId, req.user.role, req.user.user_id]
    );
    res.status(200).json({ success: true, coordinators: rows });
  } catch (error) {
    handleError(res, error, 'List Assignees Error:');
  }
};

// ---------- field photo + geotag ----------
const toPhoto = (r) => ({
  image: `data:image/jpeg;base64,${r.photo_data.toString('base64')}`,
  latitude: r.latitude,
  longitude: r.longitude,
  captured_at: r.captured_at,
});

// GET /api/tasks/:id/photo   (anyone who can see the task)
const getPhoto = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });
    const vis = visibility(req.user, 2);
    const seen = await db.query(
      `SELECT 1 FROM tasks t JOIN projects p ON p.pro_id = t.project_id WHERE t.task_id = $1 AND ${vis.sql}`,
      [id, ...vis.params]);
    if (!seen.rows[0]) return res.status(404).json({ success: false, message: 'Task not found' });
    const { rows } = await db.query('SELECT * FROM task_photos WHERE photo_task_id = $1', [id]);
    res.json({ success: true, photo: rows[0] ? toPhoto(rows[0]) : null });
  } catch (error) {
    handleError(res, error, 'Get Photo Error:');
  }
};

// POST /api/tasks/:id/photo   (the Coordinator the task is assigned to). Replaces any earlier photo.
const savePhoto = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid task id' });

    const { image, latitude = null, longitude = null } = req.body || {};
    const prefix = 'data:image/jpeg;base64,';
    const data = typeof image === 'string' && image.startsWith(prefix)
      ? Buffer.from(image.slice(prefix.length), 'base64') : null;
    if (!data || data[0] !== 0xff || data[1] !== 0xd8 || data.length > 2 * 1024 * 1024) {
      return res.status(400).json({ success: false, message: 'Photo must be a JPEG under 2 MB' });
    }
    const inRange = (v, max) => typeof v === 'number' && Math.abs(v) <= max;
    const noGps = latitude === null && longitude === null;
    if (!noGps && !(inRange(latitude, 90) && inRange(longitude, 180))) {
      return res.status(400).json({ success: false, message: 'Invalid GPS location' });
    }

    const photo = await withTransaction(async (client) => {
      await loadForChange(client, id, req.user);
      const { rows } = await client.query(
        `INSERT INTO task_photos (photo_task_id, photo_user_id, photo_data, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (photo_task_id) DO UPDATE SET photo_user_id = $2, photo_data = $3,
           latitude = $4, longitude = $5, captured_at = NOW()
         RETURNING *`,
        [id, req.user.user_id, data, latitude, longitude]);
      await audit(client, req.user.user_id, 'UPDATE', id, { changed: ['photo'] });
      return toPhoto(rows[0]);
    });

    res.status(201).json({ success: true, message: 'Photo saved', photo });
  } catch (error) {
    handleError(res, error, 'Save Photo Error:');
  }
};

module.exports = { getPhoto, savePhoto, listTasks, getTask, createTask, updateTask, updateStatus, deleteTask, listAssignees, listRemarks, addRemark };
